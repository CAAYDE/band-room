import { Analytics } from "@vercel/analytics/next";
import type { Metadata, Viewport } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "합주실 예약",
  description: "동아리 합주실 주간 예약 시간표",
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
