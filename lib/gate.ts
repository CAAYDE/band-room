/**
 * 사이트 접근 게이트.
 *
 * 동아리 부원끼리 쓰는 시간표라 개인 계정은 두지 않는다. 공용 비밀번호 하나로
 * 외부인만 막는다.
 *
 * 쿠키에는 비밀번호가 아니라 "발급 시각 + 그 시각에 대한 HMAC" 을 넣는다.
 *   br_gate = <발급 시각(초)>.<HMAC-SHA256(key=SITE_PASSWORD, "band-room-gate-v2:<발급 시각>")>
 * 서버가 세션을 들고 있을 필요가 없고, 비밀번호를 바꾸면 발급된 쿠키가 전부 무효가 된다.
 * 발급 시각을 서명에 묶어 두었으므로 GATE_COOKIE_MAX_AGE 가 지나면 쿠키를 들고 있어도
 * 통과하지 못한다 (예전 토큰은 만료가 없었다).
 *
 * Supabase 는 서버에서만 부르고 브라우저에는 키가 없다. 그래서 이 게이트를 지나지 않으면
 * 화면도 DB 도 닿지 않는다. (lib/supabase.ts 참고)
 */
export const GATE_COOKIE = "br_gate";

/** 비밀번호가 설정되지 않았으면 게이트를 열어둔다. */
export function gatePassword(): string | null {
  const v = process.env.SITE_PASSWORD;
  return v && v.length > 0 ? v : null;
}

export function isGateEnabled(): boolean {
  return gatePassword() !== null;
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * edge(middleware)와 node(server action) 양쪽에서 같은 결과가 나와야 하므로
 * 두 런타임에 모두 있는 Web Crypto 를 쓴다.
 */
async function sign(password: string, issuedAt: number): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(`band-room-gate-v2:${issuedAt}`)));
}

/** 로그인에 성공했을 때 쿠키에 넣을 값. */
export async function issueGateToken(password: string): Promise<string> {
  const issuedAt = Math.floor(Date.now() / 1000);
  return `${issuedAt}.${await sign(password, issuedAt)}`;
}

/** 길이가 같을 때 내용 비교 시간이 값에 따라 달라지지 않게 한다. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 쿠키 유효기간. 부원이 학기 내내 다시 입력하지 않아도 되게 넉넉히 둔다. */
export const GATE_COOKIE_MAX_AGE = 60 * 60 * 24 * 180;

/** 쿠키 값이 현재 비밀번호로 서명되었고 아직 만료되지 않았는가. */
export async function isValidGateCookie(value: string | undefined): Promise<boolean> {
  const password = gatePassword();
  if (!password) return true; // 게이트 자체가 꺼져 있다
  if (!value) return false;

  const m = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(value);
  if (!m) return false;
  const issuedAt = Number(m[1]);
  const now = Math.floor(Date.now() / 1000);
  // 서버 간 시계 차이로 몇 분 미래인 것까지는 받아준다.
  if (issuedAt > now + 300 || now - issuedAt > GATE_COOKIE_MAX_AGE) return false;

  return timingSafeEqual(m[2], await sign(password, issuedAt));
}
