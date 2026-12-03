// node --experimental-strip-types --test lib/slots.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCells,
  durationChoices,
  formatDuration,
  formatDurationShort,
  formatMin,
  isFree,
  maxFreeEnd,
  pickDuration,
  suggestAlternatives,
  SLOT_STARTS,
  type Busy,
} from "./slots.ts";

const h = (hh: number, mm = 0) => hh * 60 + mm;
const b = (id: string, s: number, e: number): Busy => ({ id, start: s, end: e, label: id });

// 실제 댓글: 11/3 — 개인연습 14~15, 15~17, 해피합주 17~(끝 미정→앱에선 20시까지라고 가정), 자유합주 20~
const nov3 = [b("임하람", h(14), h(15)), b("정용진", h(15), h(17)), b("해피", h(17), h(20)), b("자유", h(20), h(22))];

test("슬롯은 09:00~23:30, 30개", () => {
  assert.equal(SLOT_STARTS.length, 30);
  assert.equal(SLOT_STARTS[0], h(9));
  assert.equal(SLOT_STARTS.at(-1), h(23, 30));
});

test("맞닿은 예약은 겹치지 않는다 (반개구간)", () => {
  assert.equal(isFree(nov3, h(13), h(14)), true);
  assert.equal(isFree(nov3, h(22), h(24)), true);
  assert.equal(isFree(nov3, h(13, 30), h(14, 30)), false);
});

test("maxFreeEnd: 다음 예약 시작까지, 원인도 알려준다", () => {
  const r = maxFreeEnd(nov3, h(11), 300);
  assert.equal(r.end, h(14));
  assert.equal(r.blocker?.id, "임하람");
});

test("maxFreeEnd: 최대 길이에 막히면 blocker 는 null", () => {
  const r = maxFreeEnd([], h(10), 300);
  assert.equal(r.end, h(15));
  assert.equal(r.blocker, null);
});

test("maxFreeEnd: 자정(24:00)을 넘지 않는다", () => {
  assert.equal(maxFreeEnd(nov3, h(22), 300).end, h(24));
});

test("maxFreeEnd: 시작 칸이 막혀 있으면 end === start", () => {
  const r = maxFreeEnd(nov3, h(15, 30), 300);
  assert.equal(r.end, h(15, 30));
  assert.equal(r.blocker?.id, "정용진");
});

test("durationChoices: 겹치는 길이는 ok=false", () => {
  // 12:00 시작 → 14:00 에 막힘: 1h, 1.5h, 2h 만 가능
  const c = durationChoices(nov3, h(12), 300);
  assert.deepEqual(
    c.filter((x) => x.ok).map((x) => x.minutes),
    [60, 90, 120],
  );
  assert.equal(c.find((x) => x.minutes === 300)?.ok, false);
});

test("durationChoices: 최대 길이 설정보다 긴 칩은 아예 없다", () => {
  const c = durationChoices([], h(10), 240);
  assert.equal(c.some((x) => x.minutes === 300), false);
});

test("durationChoices: 30분짜리 틈이면 30분 칩을 보여준다", () => {
  const busy = [b("a", h(18), h(19, 30)), b("b", h(20), h(22))];
  const c = durationChoices(busy, h(19, 30), 300);
  assert.deepEqual(c.filter((x) => x.ok).map((x) => x.minutes), [30]);
});

test("durationChoices: 수정 중인 기존 길이(3.5h)가 칩에 들어온다", () => {
  const c = durationChoices([], h(10), 300, 210);
  assert.ok(c.some((x) => x.minutes === 210 && x.ok));
});

test("pickDuration: 원하는 길이가 안 되면 그 이하에서 가장 긴 것", () => {
  const c = durationChoices(nov3, h(12), 300);
  assert.equal(pickDuration(c, 180), 120);
  assert.equal(pickDuration(c, 90), 90);
});

test("pickDuration: 전부 막히면 null", () => {
  assert.equal(pickDuration(durationChoices(nov3, h(14), 300), 120), null);
});

test("suggestAlternatives: 같은 길이로 가장 가까운 빈 시간, 동률이면 늦은 쪽", () => {
  // 11/16 재현: 18~20 축가합주가 있는데 승민팀이 18:00 부터 2시간을 원함
  const busy = [b("개인연습", h(17), h(18)), b("축가", h(18), h(20))];
  const alt = suggestAlternatives(busy, h(18), 120);
  // 20:00 (+120) 과 15:00 (-180)… 가장 가까운 건 20:00, 다음은 20:30
  assert.deepEqual(alt[0], { start: h(20), end: h(22) });
  assert.equal(alt.length, 2);
});

test("suggestAlternatives: 지난 시각은 제안하지 않는다", () => {
  const busy = [b("x", h(18), h(20))];
  const alt = suggestAlternatives(busy, h(18), 120, { notBefore: h(17) });
  assert.ok(alt.every((a) => a.start >= h(17)));
});

test("suggestAlternatives: 동률이면 늦은 시각 먼저", () => {
  // 12:00~14:00 이 막혀 있고 12:30 에 1시간을 원함.
  // 후보 거리: 14:00(+90), 11:00(-90), 14:30(+120), 10:30(-120) → 동률은 늦은 쪽 먼저
  const busy = [b("x", h(12), h(14))];
  const alt = suggestAlternatives(busy, h(12, 30), 60, { limit: 3 });
  assert.deepEqual(alt.map((a) => a.start), [h(14), h(11), h(14, 30)]);
});

test("buildCells: 빈 칸은 30분마다 하나 — 정시·반 어디서든 바로 시작", () => {
  const busy = [b("x", h(19, 30), h(21))];
  const cells = buildCells((m) => (isFree(busy, m, m + 30) ? "open" : "busy"));
  const at = (m: number) => cells.find((c) => c.start === m);
  assert.deepEqual(at(h(18)), { start: h(18), span: 1, state: "open" });
  assert.deepEqual(at(h(18, 30)), { start: h(18, 30), span: 1, state: "open" });
  assert.deepEqual(at(h(19)), { start: h(19), span: 1, state: "open" });
  assert.equal(at(h(19, 30)), undefined);
  assert.equal(at(h(20)), undefined);
  assert.deepEqual(at(h(21, 30)), { start: h(21, 30), span: 1, state: "open" });
  // 09:00~24:00 = 30칸에서 막힌 3칸을 뺀 27칸
  assert.equal(cells.length, 27);
});

test("buildCells: 미리 작성(closed) 칸도 30분마다", () => {
  const cells = buildCells(() => "closed");
  assert.equal(cells.length, 30);
  assert.ok(cells.every((c) => c.span === 1));
});

test("buildCells: 지난 칸은 앞뒤 모두 지났으면 1시간으로 합친다", () => {
  const cells = buildCells((m) => (m < h(12) ? "past" : "open"));
  const at = (m: number) => cells.find((c) => c.start === m);
  assert.deepEqual(at(h(11)), { start: h(11), span: 2, state: "past" });
  assert.equal(at(h(11, 30)), undefined);
  assert.deepEqual(at(h(12)), { start: h(12), span: 1, state: "open" });
});

test("buildCells: 앞 30분은 지났고 뒤 30분은 남았으면 쪼갠다", () => {
  const now = h(14, 10);
  const cells = buildCells((m) => (m <= now ? "past" : "open"));
  const at = (m: number) => cells.find((c) => c.start === m);
  assert.deepEqual(at(h(14)), { start: h(14), span: 1, state: "past" });
  assert.deepEqual(at(h(14, 30)), { start: h(14, 30), span: 1, state: "open" });
});

test("표기", () => {
  assert.equal(formatMin(h(9)), "09:00");
  assert.equal(formatMin(h(19, 30)), "19:30");
  assert.equal(formatMin(h(24)), "24:00");
  assert.equal(formatDuration(90), "1시간 30분");
  assert.equal(formatDuration(120), "2시간");
  assert.equal(formatDuration(30), "30분");
  assert.equal(formatDurationShort(90), "1.5시간");
  assert.equal(formatDurationShort(300), "5시간");
});
