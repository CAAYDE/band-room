import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Supabase 는 서버에서만 부른다. 브라우저에는 URL 도 키도 내려보내지 않는다.
 *
 * 예전에는 Realtime 구독 때문에 anon 키가 브라우저 번들에 들어 있었고, 개발자 도구만
 * 열면 키를 꺼내 사이트 비밀번호를 거치지 않고 DB RPC 를 직접 부를 수 있었다.
 * 지금은 이 파일이 "server-only" 라 클라이언트 컴포넌트가 import 하면 빌드가 실패한다.
 *
 * 키 선택 순서
 *   1. SUPABASE_SECRET_KEY  — 서버 전용 키. 설정되면 009 로 anon 권한을 전부 닫을 수 있다.
 *   2. SUPABASE_ANON_KEY    — 서버 전용 이름의 anon 키
 *   3. NEXT_PUBLIC_SUPABASE_ANON_KEY — 예전 이름. 이 이름이라도 클라이언트 코드가 읽지 않는 한
 *      번들에 들어가지 않는다. 환경변수 이름을 바꾸기 전까지의 호환용이다.
 */
function supabaseUrl(): string {
  return process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
}

function supabaseKey(): string {
  return (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ""
  );
}

export function isConfigured(): boolean {
  return Boolean(supabaseUrl() && supabaseKey());
}

/** 서버 컴포넌트 / 서버 액션 / 라우트 핸들러용. 세션을 들고 다니지 않는다. */
export function createServerClient(): SupabaseClient {
  const url = supabaseUrl();
  const key = supabaseKey();
  if (!url || !key) {
    throw new Error("Supabase 환경변수가 설정되지 않았습니다. README 의 환경변수 항목을 확인하세요.");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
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
  /** 예약한 사람 (011). 그 전에 만든 예약이나 옛 화면에서 만든 예약은 null. */
  booked_by: string | null;
};

/** 자동완성과 "새 팀인가" 판정용. */
export type TeamInfo = {
  name: string;
  color: string;
  /** 최근(지난 TEAM_RECENT_DAYS 일 ~ 앞으로) 취소되지 않은 예약 수. 팀 이름 추천 순서·필터에 쓴다. */
  recent: number;
};

export type Settings = {
  /** null 이면 주간 예약 횟수 무제한. */
  max_reservations_per_week: number | null;
  max_duration_hours: number;
  booking_opens_at: string | null;
};
