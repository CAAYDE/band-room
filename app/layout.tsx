import { Analytics } from "@vercel/analytics/next";
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";

import "./globals.css";

/**
 * 서버 함수를 서울에서 실행한다.
 *
 * 기본값(iad1, 워싱턴DC)이면 요청이 "한국 사용자 → 서울 엣지 → 미국 함수 →
 * 한국 Supabase → 미국 함수 → 사용자" 로 태평양을 두 번 건넌다. 측정해보니
 * DB 를 안 쓰는 페이지도 265ms, DB 를 한 번 쓰면 540ms~2,470ms 였다.
 * 함수를 서울로 옮기면 사용자와도 DB 와도 같은 지역이 된다.
 */
export const preferredRegion = ["icn1"];

export const metadata: Metadata = {
  title: "합주실 예약",
  description: "동아리 합주실 주간 예약 시간표",
  // 내부용 사이트이므로 검색 결과에 노출하지 않는다. (app/robots.ts 와 함께 쓴다)
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // 모바일에서 입력 필드 포커스 시 자동 확대되는 것을 막되, 사용자가 직접 확대하는 건 막지 않는다.
  maximumScale: 5,
  themeColor: "#ffffff",
};

/**
 * 모든 페이지를 요청 시점에 렌더링한다. CSP nonce 가 요청마다 새로 발급되므로
 * (middleware.ts) 미리 만들어 둔 정적 HTML 에는 맞는 nonce 가 없어 스크립트가 막힌다.
 * headers() 를 한 번 읽으면 Next 가 이 레이아웃 아래를 전부 동적으로 처리한다.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await headers();
  return (
    <html lang="ko">
      <body className="antialiased">
        {children}
        <Analytics />
      </body>
    </html>
  );
}
