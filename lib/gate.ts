/**
 * 사이트 접근 게이트.
 *
 * 동아리 부원끼리 쓰는 시간표라 개인 계정은 두지 않는다. 공용 비밀번호 하나로
 * 외부인만 막는다.
 *
 * 쿠키에는 비밀번호가 아니라 비밀번호에서 파생한 토큰을 넣는다. 토큰은
 * SITE_PASSWORD 만 있으면 언제든 다시 계산할 수 있으므로 서버가 세션을 들고
 * 있을 필요가 없고, 비밀번호를 바꾸면 발급된 쿠키가 전부 무효가 된다.
 *
 * 한계를 분명히 해둔다. 이 게이트는 Next.js 로 들어오는 요청만 막는다.
 * 브라우저 번들에 있는 Supabase anon 키로 REST 를 직접 부르는 것은 막지 못한다
 * (Realtime 이 anon select 정책에 의존하기 때문에 그 정책을 닫을 수 없다).
 * 지나가는 사람을 막는 현관문이지 금고가 아니다.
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

/**
 * 쿠키에 넣을 값. edge(middleware)와 node(server action) 양쪽에서 같은 결과가
 * 나와야 하므로 두 런타임에 모두 있는 Web Crypto 를 쓴다.
 */
export async function gateToken(password: string): Promise<string> {
  const data = new TextEncoder().encode(`${password}:band-room-gate-v1`);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** 길이가 같을 때 내용 비교 시간이 값에 따라 달라지지 않게 한다. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 쿠키 값이 현재 비밀번호에서 나온 것인가. */
export async function isValidGateCookie(value: string | undefined): Promise<boolean> {
  const password = gatePassword();
  if (!password) return true; // 게이트 자체가 꺼져 있다
  if (!value) return false;
  return timingSafeEqual(value, await gateToken(password));
}

/** 쿠키 유효기간. 부원이 학기 내내 다시 입력하지 않아도 되게 넉넉히 둔다. */
export const GATE_COOKIE_MAX_AGE = 60 * 60 * 24 * 180;
