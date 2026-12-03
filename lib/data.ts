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
      error: string | null;
    };

const BASE_COLUMNS = "id, room_id, team_id, team_name, starts_at, ends_at, memo, created_at";
/** 005 이후 team_color, 011 이후 booked_by. */
const FULL_COLUMNS = `${BASE_COLUMNS}, team_color, booked_by`;
/** 예약 기간이 반월 단위라 한 달 남짓이면 열려 있는 예약을 다 덮는다. */
const UPCOMING_DAYS = 35;
/**
 * 팀 이름 추천(datalist)에는 이 기간 안에 예약이 있는 팀만 띄운다.
 * teams 표에는 시험용 이름(폭도1, asd …)과 한 번 쓰고 만 이름이 쌓여 있어서,
 * 전부 띄우면 목록이 길고 지저분하다. 표 자체는 색 조회에 계속 전부 쓴다.
 */
const TEAM_RECENT_DAYS = 60;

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

  const readWeek = (columns: string) =>
    supabase
      .from("reservations_public")
      .select(columns)
      .gte("starts_at", toUtcIso(start))
      .lt("starts_at", toUtcIso(end))
      .order("starts_at");

  const readUpcoming = (columns: string) =>
    supabase
      .from("reservations_public")
      .select(columns)
      .gt("ends_at", toUtcIso(now))
      .lt("starts_at", toUtcIso(addDays(now, UPCOMING_DAYS)))
      .order("starts_at")
      .limit(500);

  // 최근 예약의 팀 이름만. 취소된 예약은 뷰가 이미 뺀다.
  const readRecentTeams = () =>
    supabase
      .from("reservations_public")
      .select("team_name")
      .gte("starts_at", toUtcIso(addDays(now, -TEAM_RECENT_DAYS)))
      .limit(2000);

  // 여섯 질의를 한 번에 보낸다. 주간 예약은 방을 통틀어도 수십 건 수준이라
  // 방 구분 없이 받아 메모리에서 거르는 편이 왕복을 줄인다.
  const [roomsRes, firstResv, firstUpcoming, teamsRes, settingsRes, recentRes] = await Promise.all([
    supabase
      .from("rooms")
      .select("id, name, sort_order, is_active")
      .eq("is_active", true)
      .order("sort_order")
      .order("name"),
    readWeek(FULL_COLUMNS),
    readUpcoming(FULL_COLUMNS),
    supabase.from("teams").select("name, color").order("created_at", { ascending: false }).limit(500),
    supabase
      .from("settings")
      .select("max_reservations_per_week, max_duration_hours, booking_opens_at")
      .eq("id", 1)
      .single(),
    readRecentTeams(),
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
      error: "합주실 목록을 불러오지 못했습니다. 잠시 후 새로고침해주세요.",
    };
  }

  if (resvRes.error) console.error("[loadWeek] reservations", resvRes.error);
  // 아래 둘은 보조 정보다. 실패해도 시간표는 그대로 보여준다.
  if (upcomingRes.error) console.error("[loadWeek] upcoming", upcomingRes.error);
  if (teamsRes.error) console.error("[loadWeek] teams", teamsRes.error);
  if (recentRes.error) console.error("[loadWeek] recent teams", recentRes.error);

  const recentCount = new Map<string, number>();
  for (const r of (recentRes.data ?? []) as { team_name: string }[]) {
    recentCount.set(r.team_name, (recentCount.get(r.team_name) ?? 0) + 1);
  }
  const teams: TeamInfo[] = ((teamsRes.data ?? []) as Omit<TeamInfo, "recent">[]).map((t) => ({
    ...t,
    recent: recentCount.get(t.name) ?? 0,
  }));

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
    error: resvRes.error ? "예약 목록을 불러오지 못했습니다. 잠시 후 새로고침해주세요." : null,
  };
}

export { ymd };
