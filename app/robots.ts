import type { MetadataRoute } from "next";

/** 동아리 내부용 사이트라 검색 엔진에 노출하지 않는다. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/" } };
}
