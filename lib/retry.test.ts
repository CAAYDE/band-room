// node --experimental-strip-types --test lib/retry.test.ts
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { fetchWithJwtRetry, RETRY_DELAYS_MS } from "./retry.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const future = () =>
  Response.json({ code: "PGRST303", message: "JWT issued at future" }, { status: 401 });

/** 준비한 응답을 차례로 돌려주는 가짜 fetch. 마지막 것은 계속 반복한다. */
function stub(...replies: (() => Response)[]) {
  const calls: (RequestInit | undefined)[] = [];
  globalThis.fetch = async (_input, init) => {
    calls.push(init);
    return replies[Math.min(calls.length, replies.length) - 1]();
  };
  return calls;
}

test("정상 응답은 한 번만 보낸다", async () => {
  const calls = stub(() => Response.json([]));
  assert.equal((await fetchWithJwtRetry("http://x")).status, 200);
  assert.equal(calls.length, 1);
});

test("JWT issued at future 면 같은 요청을 signal 을 붙여 다시 보낸다", async () => {
  const calls = stub(future, () => Response.json({ ok: true }));
  const res = await fetchWithJwtRetry("http://x", { method: "POST", body: "{}" });
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.method, "POST");
  assert.equal(calls[1]?.body, "{}");
  assert.ok(calls[1]?.signal);
});

test("계속 실패하면 정해진 횟수에서 멈추고 본문을 읽을 수 있는 401 을 돌려준다", async () => {
  const calls = stub(future);
  const res = await fetchWithJwtRetry("http://x");
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, "PGRST303");
  assert.equal(calls.length, RETRY_DELAYS_MS.length + 1);
});

test("다른 오류는 재시도하지 않는다", async () => {
  for (const reply of [
    () => Response.json({ code: "PGRST301" }, { status: 401 }),
    () => new Response("not json", { status: 401 }),
    () => Response.json({ code: "PGRST303", message: "JWT issued at future" }, { status: 503 }),
  ]) {
    const calls = stub(reply);
    await fetchWithJwtRetry("http://x");
    assert.equal(calls.length, 1);
  }
});

test("네트워크 오류는 재시도하지 않고 그대로 던진다", async () => {
  let n = 0;
  globalThis.fetch = async () => {
    n++;
    throw new TypeError("fetch failed");
  };
  await assert.rejects(fetchWithJwtRetry("http://x"), TypeError);
  assert.equal(n, 1);
});

test("본문이 없는 HEAD 응답은 proxy-status 헤더로 알아본다", async () => {
  const calls = stub(
    () => new Response(null, { status: 401, headers: { "proxy-status": "PostgREST; error=PGRST303" } }),
    () => new Response(null, { status: 200 }),
  );
  assert.equal((await fetchWithJwtRetry("http://x", { method: "HEAD" })).status, 200);
  assert.equal(calls.length, 2);
});
