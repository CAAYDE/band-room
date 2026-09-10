import { NextResponse } from "next/server";
import {
  HOURS,
  formatRangeKo,
  isoFor,
  parseWeekKey,
  toKST,
  toUtcIso,
  weekDays,
  weekKey,
  weekStart,
  weekdayKo,
  ymd,
} from "@/lib/time";

export const dynamic = "force-dynamic";
// 라우트 핸들러는 레이아웃을 거치지 않으므로 리전을 따로 지정한다. (app/layout.tsx 참고)
export const preferredRegion = ["icn1"];

/**
 * KST 고정 계산의 회귀 테스트. 개발 환경에서만 열린다.
 * 서버 TZ 를 UTC 로 두고 (`TZ=UTC npm run dev`) 호출해야 의미가 있다 — Vercel 이 UTC 이기 때문이다.
 */
export async function GET() {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const out: string[] = [];
  const ok = (label: string, got: unknown, want: unknown) =>
    out.push(`${String(got) === String(want) ? "PASS" : "FAIL"}  ${label}  got=${got} want=${want}`);

  // 2026-09-08 은 화요일. 그 주의 시작은 2026-09-07(월).
  ok("weekStart(화요일) → 월요일", ymd(weekStart(new Date("2026-09-08T05:00:00Z"))), "2026-09-07");
  // UTC 2026-09-06T16:00Z = KST 09-07 01:00 (월) → 그 주 월요일은 09-07
  ok("UTC 자정 경계", ymd(weekStart(new Date("2026-09-06T16:00:00Z"))), "2026-09-07");
  // UTC 2026-09-06T14:00Z = KST 09-06 23:00 (일) → 그 주 월요일은 08-31
  ok("일요일 밤은 이전 주", ymd(weekStart(new Date("2026-09-06T14:00:00Z"))), "2026-08-31");

  ok("weekDays 길이", weekDays(new Date("2026-09-08T05:00:00Z")).length, 7);
  ok("weekDays 첫날", ymd(weekDays(new Date("2026-09-08T05:00:00Z"))[0]), "2026-09-07");
  ok("weekDays 마지막날", ymd(weekDays(new Date("2026-09-08T05:00:00Z"))[6]), "2026-09-13");

  ok("weekdayKo(월)", weekdayKo(new Date("2026-09-07T03:00:00Z")), "월");
  ok("weekdayKo(일)", weekdayKo(new Date("2026-09-13T03:00:00Z")), "일");

  ok("isoFor 09시", isoFor("2026-09-07", 9), "2026-09-07T00:00:00.000Z");
  ok("isoFor 23시", isoFor("2026-09-07", 23), "2026-09-07T14:00:00.000Z");
  ok("isoFor 24시 → 다음날 00시", isoFor("2026-09-07", 24), "2026-09-07T15:00:00.000Z");

  ok("toUtcIso 는 Z 형태", toUtcIso(weekStart(new Date("2026-09-08T05:00:00Z"))), "2026-09-06T15:00:00.000Z");
  ok("toKST 시각", toKST("2026-09-07T00:00:00.000Z").getHours(), 9);
  ok("HOURS 범위", `${HOURS[0]}-${HOURS[HOURS.length - 1]}/${HOURS.length}`, "9-23/15");
  ok("weekKey", weekKey(new Date("2026-09-08T05:00:00Z")), "2026-09-07");
  ok("parseWeekKey 왕복", ymd(parseWeekKey("2026-09-09")!), "2026-09-07");
  ok("parseWeekKey 잘못된 값", String(parseWeekKey("nope")), "null");
  ok(
    "formatRangeKo",
    formatRangeKo(new Date("2026-09-07T00:00:00Z"), new Date("2026-09-07T02:00:00Z")),
    "9/7(월) 09:00–11:00",
  );
  ok(
    "formatRangeKo 24시 종료",
    formatRangeKo(new Date("2026-09-07T14:00:00Z"), new Date("2026-09-07T15:00:00Z")),
    "9/7(월) 23:00–24:00",
  );

  return NextResponse.json({ result: out }, { headers: { "Cache-Control": "no-store" } });
}
