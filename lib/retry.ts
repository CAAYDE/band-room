/**
 * Supabase 가 "JWT issued at future"(PGRST303, 401) 로 거절한 요청만 다시 보낸다.
 *
 * 왜: 한동안 조용하다가 들어온 첫 요청이 간헐적으로 이 오류로 떨어진다 (2026-12-16 로그 점검).
 *   Supabase 문서는 구버전 PostgREST 의 시각 검증 버그로 설명한다. 우리 키나 코드 문제가 아니고,
 *   곧바로 다시 보내면 통과한다.
 *
 * 쓰기(RPC)도 안전하다: 인증 단계의 거절이라 함수가 실행되기 전이다. 예약이 두 번 잡히지 않는다.
 * 그래서 다른 오류(다른 401, 5xx, 네트워크 끊김)는 절대 여기서 재시도하지 않는다.
 * 그쪽은 DB 까지 닿았는지 알 수 없다.
 */
const CODE = "PGRST303";
/** 재시도 전 대기(ms). 길이가 곧 최대 재시도 횟수다. */
export const RETRY_DELAYS_MS = [300, 1000];

/**
 * PGRST303 은 만료 같은 다른 클레임 오류에도 쓰이지만, 모두 인증 단계의 거절이라 다시 보내도 해가 없다.
 * 헤더를 먼저 보는 이유: /api/health 의 HEAD 요청은 본문이 없다. (proxy-status: PostgREST; error=PGRST303)
 */
async function isJwtClaimError(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  if (res.headers.get("proxy-status")?.includes(CODE)) return true;
  try {
    // 본문은 supabase-js 도 읽어야 하므로 복사본을 읽는다.
    const body = (await res.clone().json()) as { code?: unknown } | null;
    return body?.code === CODE;
  } catch {
    return false;
  }
}

export async function fetchWithJwtRetry(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  let res = await fetch(input, init);
  for (const [i, delay] of RETRY_DELAYS_MS.entries()) {
    if (!(await isJwtClaimError(res))) return res;
    console.warn(`[supabase] ${CODE} 재시도 ${i + 1}/${RETRY_DELAYS_MS.length}`);
    await new Promise((resolve) => setTimeout(resolve, delay));
    // signal 이 꼭 있어야 한다. Next/React 는 한 렌더 안의 같은 GET 을 하나로 합쳐서,
    // signal 없이 다시 부르면 서버로 가지 않고 방금 받은 401 을 그대로 돌려준다.
    res = await fetch(input, { ...init, signal: init?.signal ?? new AbortController().signal });
  }
  return res;
}
