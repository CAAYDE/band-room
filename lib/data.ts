import {
  createServerClient,
  isConfigured,
  type Reservation,
  type Room,
  type Settings,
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
      settings: Settings;
      error: string | null;
    };

const RESERVATION_COLUMNS =
  "id, room_id, team_id, team_name, starts_at, ends_at, memo, created_at";

export { isConfigured };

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

  const readWeek = (columns: string) =>
    supabase
      .from("reservations_public")
      .select(columns)
      .gte("starts_at", toUtcIso(start))
      .lt("starts_at", toUtcIso(end))
      .order("starts_at");

  // 세 질의를 한 번에 보낸다.
  //
  // 예전에는 rooms 를 먼저 await 해서 roomId 를 얻은 뒤 예약을 읽었다. 그러면
  // Supabase 왕복이 두 번이 되는데, 주간 예약은 방을 통틀어도 수십 건 수준이라
  // 방 구분 없이 한 주를 통째로 받아 메모리에서 거르는 편이 더 빠르다.
  const [roomsRes, firstResv, settingsRes] = await Promise.all([
    supabase
      .from("rooms")
      .select("id, name, sort_order, is_active")
      .eq("is_active", true)
      .order("sort_order")
      .order("name"),
    readWeek(`${RESERVATION_COLUMNS}, team_color`),
    supabase
      .from("settings")
      .select("max_reservations_per_week, max_duration_hours, booking_opens_at")
      .eq("id", 1)
      .single(),
  ]);

  // team_color 는 005 마이그레이션에서 뷰에 추가된다.
  // 마이그레이션보다 이 코드가 먼저 배포되어도 시간표가 비지 않도록,
  // 컬럼이 없으면 색 없이 한 번 더 읽는다. 마이그레이션 후에는 이 경로를 타지 않는다.
  const resvRes =
    firstResv.error && firstResv.error.message.includes("team_color")
      ? await readWeek(RESERVATION_COLUMNS)
      : firstResv;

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
      settings,
      error: "합주실 목록을 불러오지 못했습니다. 잠시 후 새로고침해주세요.",
    };
  }

  if (resvRes.error) console.error("[loadWeek] reservations", resvRes.error);

  const rooms = (roomsRes.data ?? []) as Room[];
  const roomId = rooms.find((r) => r.id === requestedRoomId)?.id ?? rooms[0]?.id ?? "";
  // select 를 문자열 변수로 넘기면 supabase-js 가 행 타입을 추론하지 못한다.
  // 컬럼 목록은 바로 위에서 우리가 정한 것이므로 unknown 을 거쳐 단언한다.
  const all = (resvRes.data ?? []) as unknown as Reservation[];

  return {
    configured: true,
    rooms,
    roomId,
    reservations: all.filter((r) => r.room_id === roomId),
    settings,
    error: resvRes.error ? "예약 목록을 불러오지 못했습니다. 잠시 후 새로고침해주세요." : null,
  };
}

export { ymd };
