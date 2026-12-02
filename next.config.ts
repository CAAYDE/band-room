import type { NextConfig } from "next";

/**
 * 보안 관련 설정.
 *
 * - 브라우저용 소스맵을 만들지 않는다. 개발자 도구에서 원본 소스(주석 포함)가 보이지 않고
 *   압축된 번들만 보인다. (Next 기본값도 false 지만 실수로 켜지지 않게 명시한다)
 * - X-Powered-By 헤더를 빼서 프레임워크를 광고하지 않는다.
 * - 모든 응답에 공통 보안 헤더를 붙인다. CSP 는 요청마다 nonce 가 필요해서
 *   middleware.ts 에서 붙인다.
 */
const securityHeaders = [
  // 다른 사이트가 이 앱을 iframe 으로 감싸 클릭을 가로채지 못하게 한다.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // 외부로 나가는 링크에 우리 주소의 경로·쿼리(주간, 방 id)를 흘리지 않는다.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
