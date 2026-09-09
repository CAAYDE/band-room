import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * 클라이언트는 anon 키만 쓴다. service role 키는 이 저장소 어디에도 없다.
 * 모든 쓰기는 security definer RPC 를 통해서만 이뤄지므로 필요가 없고,
 * 두지 않는 것이 가장 확실한 유출 방지다.
 */
function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`환경변수 ${name} 가 설정되지 않았습니다. .env.local 을 확인하세요.`);
  return v;
}

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

/** 서버 컴포넌트 / 서버 액션용. 세션을 들고 다니지 않는다. */
export function createServerClient(): SupabaseClient {
  return createClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("NEXT_PUBLIC_SUPABASE_ANON_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

let browserClient: SupabaseClient | null = null;

/** 브라우저용 싱글턴. Realtime 구독에만 쓴다. */
export function getBrowserClient(): SupabaseClient {
  if (!browserClient) {
    browserClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { params: { eventsPerSecond: 5 } },
    });
  }
  return browserClient;
}

// ---------------------------------------------------------------------------

export type Room = {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
};

/** reservations_public 뷰의 행. 취소된 예약은 뷰에서 이미 걸러져 있다. */
export type Reservation = {
  id: string;
  room_id: string;
  team_id: string;
  team_name: string;
  starts_at: string;
  ends_at: string;
  memo: string | null;
  created_at: string;
  /** 팀이 고른 팔레트 키. lib/colors.ts 참고. */
  team_color: string;
};

export type Settings = {
  /** null 이면 주간 예약 횟수 무제한. */
  max_reservations_per_week: number | null;
  max_duration_hours: number;
  booking_opens_at: string | null;
};
