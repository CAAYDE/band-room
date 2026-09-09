import { createServerClient, type Reservation, type Room, type Settings } from "@/lib/supabase";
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

export function isConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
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

  // 세 질의를 한 번에 보낸다.
  //
  // 예전에는 rooms 를 먼저 await 해서 roomId 를 얻은 뒤 예약을 읽었다. 그러면
  // Supabase 왕복이 두 번이 되는데, 주간 예약은 방을 통틀어도 수십 건 수준이라
  // 방 구분 없이 한 주를 통째로 받아 메모리에서 거르는 편이 더 빠르다.
  const [roomsRes, resvRes, settingsRes] = await Promise.all([
    supabase
      .from("rooms")
      .select("id, name, sort_order, is_active")
      .eq("is_active", true)
      .order("sort_order")
      .order("name"),
    supabase
      .from("reservations_public")
      .select("id, room_id, team_id, team_name, starts_at, ends_at, memo, created_at, team_color")
      .gte("starts_at", toUtcIso(start))
      .lt("starts_at", toUtcIso(end))
      .order("starts_at"),
    supabase
      .from("settings")
      .select("max_reservations_per_week, max_duration_hours, booking_opens_at")
      .eq("id", 1)
      .single(),
  ]);

  const settings: Settings = (settingsRes.data as Settings) ?? {
    max_reservations_per_week: null,
    max_duration_hours: MAX_DURATION_HOURS,
    booking_opens_at: null,
  };

  if (roomsRes.error) {
    return {
      configured: true,
      rooms: [],
      roomId: "",
      reservations: [],
      settings,
      error: `합주실 목록을 불러오지 못했습니다: ${roomsRes.error.message}`,
    };
  }

  const rooms = (roomsRes.data ?? []) as Room[];
  const roomId = rooms.find((r) => r.id === requestedRoomId)?.id ?? rooms[0]?.id ?? "";
  const all = (resvRes.data ?? []) as Reservation[];

  return {
    configured: true,
    rooms,
    roomId,
    reservations: all.filter((r) => r.room_id === roomId),
    settings,
    error: resvRes.error?.message ?? null,
  };
}

export { ymd };
