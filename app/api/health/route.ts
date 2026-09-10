import { NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase";
import { isConfigured } from "@/lib/data";

/**
 * keepalive 대상.
 *
 * Supabase 무료 프로젝트는 7일간 요청이 없으면 일시정지된다.
 * 그런데 '/' 를 ping 하면 CDN/캐시가 대신 응답해 Supabase 까지 요청이 닿지 않을 수 있다.
 * 그래서 이 엔드포인트는 캐시를 끄고 실제 쿼리를 한 번 태운 뒤 그 결과를 응답에 담는다.
 * 워크플로는 200 뿐 아니라 본문의 db 필드까지 확인한다.
 */
export const dynamic = "force-dynamic";
export const revalidate = 0;
// 라우트 핸들러는 레이아웃을 거치지 않으므로 리전을 따로 지정한다. (app/layout.tsx 참고)
export const preferredRegion = ["icn1"];

export async function GET() {
  if (!isConfigured()) {
    return NextResponse.json({ ok: false, db: "unconfigured" }, { status: 503 });
  }

  try {
    const supabase = createServerClient();
    const { count, error } = await supabase
      .from("reservations")
      .select("id", { count: "exact", head: true });

    if (error) {
      return NextResponse.json({ ok: false, db: "error", detail: error.message }, { status: 503 });
    }

    return NextResponse.json(
      { ok: true, db: "reachable", reservations: count ?? 0, at: new Date().toISOString() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return NextResponse.json(
      { ok: false, db: "error", detail: e instanceof Error ? e.message : "unknown" },
      { status: 503 },
    );
  }
}
