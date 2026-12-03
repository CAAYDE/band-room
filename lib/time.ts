import { TZDate } from "@date-fns/tz";
import { addDays, addWeeks, startOfWeek } from "date-fns";
import { formatMin } from "./slots";

/**
 * 전 구간 Asia/Seoul 고정.
 *
 * Vercel 서버는 UTC 로 돈다. "이번 주"의 경계도 "지난 시간대" 판정도 서버 로컬
 * 시각으로 계산하면 한국 시각과 어긋난다. 그래서 날짜 계산은 전부 TZDate 위에서
 * 하고, Date 의 로컬 메서드(getHours/getDay 등)는 이 파일 밖에서 쓰지 않는다.
 */
export const TZ = "Asia/Seoul";

/**
 * 운영 시간: 09:00 ~ 24:00. 예약 단위는 30분(lib/slots.ts).
 * HOURS 는 시간표의 시간 축 라벨(1시간 간격)에만 쓴다.
 */
export const OPEN_HOUR = 9;
export const CLOSE_HOUR = 24;
export const HOURS: number[] = Array.from(
  { length: CLOSE_HOUR - OPEN_HOUR },
  (_, i) => OPEN_HOUR + i,
);

/**
 * 한 번에 잡을 수 있는 최대 길이의 기본값.
 *
 * 실제 운영값은 settings.max_duration_hours 에 있고 RPC 가 그 값을 강제한다.
 * 이 상수는 settings 를 읽지 못했을 때의 폴백으로만 쓴다. (004 마이그레이션 참고)
 */
export const MAX_DURATION_HOURS = 5;

/** 지금 이 순간을 KST 로 본 시각. */
export function nowKST(): TZDate {
  return TZDate.tz(TZ);
}

/** 임의의 시각을 KST 로 본다. */
export function toKST(d: Date | string | number): TZDate {
  return new TZDate(new Date(d), TZ);
}

/** 해당 시각이 속한 주의 월요일 00:00 (KST). */
export function weekStart(d: Date | string | number): TZDate {
  return startOfWeek(toKST(d), { weekStartsOn: 1 }) as TZDate;
}

/** weekStart 로부터 n 주 이동. */
export function shiftWeek(start: Date, weeks: number): TZDate {
  return addWeeks(toKST(start), weeks) as TZDate;
}

/** 주의 7일(월~일) 00:00 목록. */
export function weekDays(start: Date): TZDate[] {
  const s = weekStart(start);
  return Array.from({ length: 7 }, (_, i) => addDays(s, i) as TZDate);
}

/** `?week=YYYY-MM-DD` 로 주고받는 키. 항상 월요일. */
export function weekKey(d: Date): string {
  return ymd(weekStart(d));
}

export function ymd(d: Date): string {
  const k = toKST(d);
  return [
    k.getFullYear(),
    String(k.getMonth() + 1).padStart(2, "0"),
    String(k.getDate()).padStart(2, "0"),
  ].join("-");
}

/** "YYYY-MM-DD" 를 KST 00:00 으로 되돌린다. 잘못된 값이면 null. */
export function parseWeekKey(s: string | undefined | null): Date | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new TZDate(y, m - 1, d, 0, 0, 0, 0, TZ);
  return Number.isNaN(dt.getTime()) ? null : weekStart(dt);
}

const WEEKDAY_KO = ["월", "화", "수", "목", "금", "토", "일"];

/** 월요일 기준 인덱스(0=월)로 요일 한글. */
export function weekdayKo(d: Date): string {
  const k = toKST(d);
  return WEEKDAY_KO[(k.getDay() + 6) % 7];
}

export function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** 그날 00:00(KST)부터의 분. */
export function minuteOfDay(d: Date | string | number): number {
  const k = toKST(d);
  return k.getHours() * 60 + k.getMinutes();
}

/**
 * 예약의 [시작분, 종료분]. 종료가 다음 날 00:00 이면 1440 으로 본다.
 * (운영 시간 제약상 종료가 자정을 넘는 경우는 00:00 정각뿐이다)
 */
export function minuteRange(startsAt: Date | string, endsAt: Date | string): [number, number] {
  const s = minuteOfDay(startsAt);
  const e = minuteOfDay(endsAt);
  return [s, e === 0 ? 24 * 60 : e];
}

export function formatRangeKo(startsAt: Date, endsAt: Date): string {
  const s = toKST(startsAt);
  const [sm, em] = minuteRange(startsAt, endsAt);
  return `${s.getMonth() + 1}/${s.getDate()}(${weekdayKo(s)}) ${formatMin(sm)}–${formatMin(em)}`;
}

/** 주 라벨: "3월 4일 – 3월 10일" */
export function formatWeekLabel(start: Date): string {
  const s = weekStart(start);
  const e = addDays(s, 6) as TZDate;
  return `${s.getMonth() + 1}월 ${s.getDate()}일 – ${e.getMonth() + 1}월 ${e.getDate()}일`;
}

/**
 * TZDate 의 toISOString() 은 "+09:00" 오프셋 형태를 낸다. 같은 시각이라 Postgres 도
 * 정상 파싱하지만, 서버·DB 로 나가는 값은 UTC "Z" 형태로 정규화해 애매함을 없앤다.
 */
export function toUtcIso(d: Date): string {
  return new Date(d.getTime()).toISOString();
}

/** "YYYY-MM-DD" + 그날 00:00 부터의 분(0~1440)을 KST 로 해석한 절대 시각의 ISO 문자열(UTC). */
export function isoForMin(dateStr: string, minute: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const nextDay = minute >= 24 * 60 ? 1 : 0;
  const mm = minute % (24 * 60);
  return toUtcIso(new TZDate(y, m - 1, d + nextDay, Math.floor(mm / 60), mm % 60, 0, 0, TZ));
}

/**
 * 예약 기간 오픈 시각. 매달 1~15일, 16일~말일을 한 기간으로 묶고
 * 각 기간은 시작일 전날 17:00(KST)에 열린다.
 *
 * supabase/migrations/007_biweekly_windows.sql 의 booking_open_at() 과 같은 규칙이다.
 * 한쪽을 고치면 다른 쪽도 고친다. (서버가 최종 판정하고, 이 함수는 화면 안내용이다)
 *
 * dateStr 은 "YYYY-MM-DD" (KST 날짜).
 */
export function bookingOpensAt(dateStr: string): TZDate {
  const [y, m, d] = dateStr.split("-").map(Number);
  const periodStartDay = d <= 15 ? 1 : 16;
  // day 0 은 전월 말일로 정규화된다. (1일의 전날)
  return new TZDate(y, m - 1, periodStartDay - 1, 17, 0, 0, 0, TZ);
}

/** "10/15(목) 17:00" */
export function formatOpenKo(d: Date | string | number): string {
  const k = toKST(d);
  return `${k.getMonth() + 1}/${k.getDate()}(${weekdayKo(k)}) ${formatMin(minuteOfDay(k))}`;
}
