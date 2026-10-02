import { NextResponse, type NextRequest } from "next/server";
import { GATE_COOKIE, isValidGateCookie } from "@/lib/gate";

/**
 * 페이지 진입에 공용 비밀번호를 건다.
 *
 * /api/health 는 열어둔다. keepalive 워크플로가 3일마다 찔러서 Supabase 를
 * 깨워야 하는데, 여기를 막으면 앱이 통째로 잠든다.
 *
 * SITE_PASSWORD 가 없으면 isValidGateCookie 가 항상 true 라 그대로 통과한다.
 * 환경변수를 깜빡했다고 해서 앱이 멈추면 안 된다. 대신 화면에 설정하라는
 * 경고를 띄운다 (app/page.tsx).
 */
export async function middleware(request: NextRequest) {
  const ok = await isValidGateCookie(request.cookies.get(GATE_COOKIE)?.value);
  if (ok) return NextResponse.next();

  const url = request.nextUrl.clone();
  url.pathname = "/login";
  // 로그인 후 원래 보려던 주간으로 돌려보낸다.
  url.searchParams.set("from", request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    /*
     * 아래를 뺀 모든 경로에 적용한다.
     *   login      로그인 화면 자체
     *   api/health keepalive 가 찌르는 곳
     *   _next/*    빌드 산출물
     *   favicon    탭 아이콘
     *   robots.txt 크롤러가 로그인 화면으로 리다이렉트되지 않고 색인 금지 규칙을 읽게 한다
     */
    "/((?!login|api/health|_next/static|_next/image|favicon.ico|robots.txt).*)",
  ],
};
