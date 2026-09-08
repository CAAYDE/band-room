import { createServerClient, type Reservation, type Room, type Settings } from "@/lib/supabase";
import { toUtcIso, weekStart, ymd } from "@/lib/time";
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

  const roomsRes = await supabase
    .from("rooms")
    .select("id, name, sort_order, is_active")
    .eq("is_active", true)
    .order("sort_order")
    .order("name");

  if (roomsRes.error) {
    return {
      configured: true,
      rooms: [],
      roomId: "",
      reservations: [],
      settings: { max_reservations_per_week: 2, booking_opens_at: null },
      error: `합주실 목록을 불러오지 못했습니다: ${roomsRes.error.message}`,
    };
  }

  const rooms = (roomsRes.data ?? []) as Room[];
  const roomId = rooms.find((r) => r.id === requestedRoomId)?.id ?? rooms[0]?.id ?? "";

  const [resvRes, settingsRes] = await Promise.all([
    supabase
      .from("reservations_public")
      .select("id, room_id, team_id, team_name, starts_at, ends_at, memo, created_at")
      .eq("room_id", roomId)
      .gte("starts_at", toUtcIso(start))
      .lt("starts_at", toUtcIso(end))
      .order("starts_at"),
    supabase.from("settings").select("max_reservations_per_week, booking_opens_at").eq("id", 1).single(),
  ]);

  return {
    configured: true,
    rooms,
    roomId,
    reservations: (resvRes.data ?? []) as Reservation[],
    settings: (settingsRes.data as Settings) ?? {
      max_reservations_per_week: 2,
      booking_opens_at: null,
    },
    error: resvRes.error?.message ?? null,
  };
}

export { ymd };
