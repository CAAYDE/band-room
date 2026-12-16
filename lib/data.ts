import {
  createServerClient,
  isConfigured,
  type Reservation,
  type Room,
  type Settings,
  type TeamInfo,
} from "@/lib/supabase";
import { MAX_DURATION_HOURS, toUtcIso, weekStart, ymd } from "@/lib/time";
import { addDays } from "date-fns";

export type WeekData =
  | { configured: false }
  | {
      configured: true;
      rooms: Room[];
      roomId: string;
      reservations: Reservation[];
      /** 지금부터 UPCOMING_DAYS 일 안의 예약 (모든 방). "내 다음 예약" 표시용. */
      upcoming: Reservation[];
      teams: TeamInfo[];
      settings: Settings;
      /** 시간표를 그릴 수 없다. 빈 시간표는 "전부 비어 있음"으로 읽히므로 점검 안내를 대신 보여준다. */
      unavailable: boolean;
    };

/**
 * 화면이 쓰는 컬럼만 고른다. team_id·created_at 은 뷰에 있지만 화면이 읽지 않으므로
 * 내려보내지 않는다 (응답 최소화 — SECURITY.md 2026-12-10).
 */
const BASE_COLUMNS = "id, room_id, team_name, starts_at, ends_at, memo";
/** 005 이후 team_color, 011 이후 booked_by. */
const FULL_COLUMNS = `${BASE_COLUMNS}, team_color, booked_by`;
/** 예약 기간이 반월 단위라 한 달 남짓이면 열려 있는 예약을 다 덮는다. */
const UPCOMING_DAYS = 35;
/**
 * 조회 전체의 제한 시간. supabase-js 는 503 같은 응답을 1·2·4초 간격으로 다시 시도하고,
 * 응답이 아예 없으면 더 오래 매달린다. 짧은 끊김은 넘기되 장애면 점검 안내를 빨리 띄운다.
 */
const LOAD_TIMEOUT_MS = 5000;

export { isConfigured };

/** 마이그레이션보다 코드가 먼저 배포됐을 때 비는 컬럼을 채운다. */
function normalize(rows: unknown[]): Reservation[] {
  return (rows as Partial<Reservation>[]).map((r) => ({
    ...(r as Reservation),
    team_color: r.team_color ?? "indigo",
    booked_by: r.booked_by ?? null,
  }));
}

/**
 * 해당 주(월~일, KST)의 예약만 읽는다.
 * 취소된 예약은 reservations_public 뷰에서 이미 걸러져 있으므로
 * 호출부가 canceled_at 필터를 빠뜨릴 수 없다.
 */
export async function loadWeek(anchor: Date, requestedRoomId?: string): Promise<WeekData> {
  if (!isConfigured()) return { configured: false };

  const supabase = createServerClient();
  const start = weekStart(anchor);
  const end = addDays(start, 7);
  const now = new Date();
  const signal = AbortSignal.timeout(LOAD_TIMEOUT_MS);

  const readWeek = (columns: string) =>
    supabase
      .from("reservations_public")
      .select(columns)
      .gte("starts_at", toUtcIso(start))
      .lt("starts_at", toUtcIso(end))
      .order("starts_at")
      .abortSignal(signal);

  const readUpcoming = (columns: string) =>
    supabase
      .from("reservations_public")
      .select(columns)
      .gt("ends_at", toUtcIso(now))
      .lt("starts_at", toUtcIso(addDays(now, UPCOMING_DAYS)))
      .order("starts_at")
      .limit(500)
      .abortSignal(signal);

  // 다섯 질의를 한 번에 보낸다. 주간 예약은 방을 통틀어도 수십 건 수준이라
  // 방 구분 없이 받아 메모리에서 거르는 편이 왕복을 줄인다.
  const [roomsRes, firstResv, firstUpcoming, teamsRes, settingsRes] = await Promise.all([
    supabase
      .from("rooms")
      .select("id, name, sort_order, is_active")
      .eq("is_active", true)
      .order("sort_order")
      .order("name")
      .abortSignal(signal),
    readWeek(FULL_COLUMNS),
    readUpcoming(FULL_COLUMNS),
    supabase
      .from("teams")
      .select("name, color")
      .order("created_at", { ascending: false })
      .limit(500)
      .abortSignal(signal),
    supabase
      .from("settings")
      .select("max_reservations_per_week, max_duration_hours, booking_opens_at")
      .eq("id", 1)
      .abortSignal(signal)
      .single(),
  ]);

  // 011(booked_by)·005(team_color) 보다 이 코드가 먼저 배포되어도 시간표가 비지 않도록,
  // 컬럼이 없다는 오류면 기본 컬럼만 다시 읽는다. 마이그레이션 후에는 이 경로를 타지 않는다.
  const missingColumn = (e: { message: string } | null) =>
    !!e && (e.message.includes("booked_by") || e.message.includes("team_color"));
  const resvRes = missingColumn(firstResv.error) ? await readWeek(BASE_COLUMNS) : firstResv;
  const upcomingRes = missingColumn(firstUpcoming.error)
    ? await readUpcoming(BASE_COLUMNS)
    : firstUpcoming;

  const settings: Settings = (settingsRes.data as Settings) ?? {
    max_reservations_per_week: null,
    max_duration_hours: MAX_DURATION_HOURS,
    booking_opens_at: null,
  };

  // DB 오류 원문은 화면에 내보내지 않는다. 테이블·컬럼 이름 같은 내부 구조가 드러난다.
  // 원인은 서버 로그(Vercel 함수 로그)에서 본다.
  if (roomsRes.error) {
    console.error("[loadWeek] rooms", roomsRes.error);
    return {
      configured: true,
      rooms: [],
      roomId: "",
      reservations: [],
      upcoming: [],
      teams: [],
      settings,
      unavailable: true,
    };
  }

  if (resvRes.error) console.error("[loadWeek] reservations", resvRes.error);
  // 아래 둘은 보조 정보다. 실패해도 시간표는 그대로 보여준다.
  if (upcomingRes.error) console.error("[loadWeek] upcoming", upcomingRes.error);
  if (teamsRes.error) console.error("[loadWeek] teams", teamsRes.error);
  // 팀 색 조회용. 팀 이름 추천에는 쓰지 않는다 (추천은 기기별 기록만 — BookingSheet).
  const teams = (teamsRes.data ?? []) as TeamInfo[];

  const rooms = (roomsRes.data ?? []) as Room[];
  const roomId = rooms.find((r) => r.id === requestedRoomId)?.id ?? rooms[0]?.id ?? "";
  const all = normalize(resvRes.data ?? []);

  return {
    configured: true,
    rooms,
    roomId,
    reservations: all.filter((r) => r.room_id === roomId),
    upcoming: normalize(upcomingRes.data ?? []),
    teams,
    settings,
    unavailable: resvRes.error !== null,
  };
}

export { ymd };
