import { NextResponse, type NextRequest } from "next/server";
import { GATE_COOKIE, isValidGateCookie } from "@/lib/gate";

/**
 * 페이지 진입에 공용 비밀번호를 건다.
 *
 * 아래 경로만 열어둔다. 접두어가 아니라 정확히 같은 경로만 통과시킨다
 * (예전 매처는 "login" 으로 "시작"하는 모든 경로를 빼서, /loginX 같은 경로도 게이트를 건너뛰었다).
 *   /login       로그인 화면 자체
 *   /api/health  keepalive 가 찌르는 곳. 막으면 Supabase 가 잠든다.
 *   /favicon.ico 탭 아이콘
 *   /robots.txt  크롤러가 로그인 화면으로 리다이렉트되지 않고 색인 금지 규칙을 읽게 한다
 * 빌드 산출물(/_next/static)은 매처에서 뺀다. 이미지 최적화(/_next/image)는 이 앱이
 * 쓰지 않으므로 게이트 뒤에 둔다 — 외부인이 건드릴 수 있는 면을 줄인다.
 *
 * SITE_PASSWORD 가 없으면 isValidGateCookie 가 항상 true 라 그대로 통과한다.
 * 환경변수를 깜빡했다고 해서 앱이 멈추면 안 된다. 대신 화면에 설정하라는
 * 경고를 띄운다 (app/page.tsx).
 */
const PUBLIC_PATHS = new Set(["/login", "/api/health", "/favicon.ico", "/robots.txt"]);

/**
 * Content-Security-Policy.
 *
 * 스크립트는 우리 출처의 파일과, 이번 요청에 발급한 nonce 가 붙은 인라인 스크립트만 실행한다.
 * Next 는 요청 헤더의 CSP 에서 nonce 를 읽어 자기가 넣는 스크립트에 자동으로 붙인다.
 * 'strict-dynamic' 은 그렇게 신뢰된 스크립트가 불러오는 스크립트(Vercel Analytics)를 허용한다.
 * 브라우저는 우리 서버 말고는 어디에도 요청하지 않는다 (Supabase 는 서버에서만 부른다).
 */
function contentSecurityPolicy(nonce: string): string {
  const dev = process.env.NODE_ENV !== "production";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Tailwind 의 style 속성(grid 위치 등) 때문에 인라인 스타일은 허용한다.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** 다음 단계로 넘기면서 CSP 를 요청(→ Next 가 nonce 를 읽음)과 응답 양쪽에 붙인다. */
function next(request: NextRequest): NextResponse {
  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

export async function middleware(request: NextRequest) {
  if (PUBLIC_PATHS.has(request.nextUrl.pathname)) return next(request);

  const ok = await isValidGateCookie(request.cookies.get(GATE_COOKIE)?.value);
  if (ok) return next(request);

  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  // 로그인 후 원래 보려던 주간으로 돌려보낸다.
  url.searchParams.set("from", request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static/).*)"],
};
