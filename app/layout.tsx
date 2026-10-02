import { Analytics } from "@vercel/analytics/next";
import type { Metadata, Viewport } from "next";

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

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body className="antialiased">
        {children}
        <Analytics />
      </body>
    </html>
  );
}
