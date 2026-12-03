"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { GATE_COOKIE, isValidGateCookie } from "@/lib/gate";
import { createServerClient } from "@/lib/supabase";
import { messageFor, needsRefresh, type RpcResult } from "@/lib/errors";
import { TEAM_COLORS } from "@/lib/colors";
import { isoForMin } from "@/lib/time";
import { CLOSE_MIN, OPEN_MIN, SLOT } from "@/lib/slots";

export type ActionState = {
  ok: boolean;
  message: string;
  /** 실패했지만 시간표를 다시 읽어야 하는 경우(겹침 등) */
  stale?: boolean;
  /** 실패 코드. 화면이 겹침일 때 대안을 보여주는 데 쓴다. */
  code?: string;
} | null;

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v : "";
}

function minute(fd: FormData, key: string): number {
  return Number.parseInt(str(fd, key), 10);
}

/**
 * 색은 팔레트 키만 통과시킨다.
 * RPC 도 같은 검사를 하지만, 잘못된 값을 굳이 DB 까지 보낼 이유가 없다.
 * 빈 값이면 null — 기존 팀의 색을 건드리지 않는다.
 */
function color(fd: FormData): string | null {
  const v = str(fd, "color");
  return (TEAM_COLORS as readonly string[]).includes(v) ? v : null;
}

/**
 * 미들웨어는 페이지 이동만 막는다. 서버 액션은 POST 라 그 경로를 타지 않으므로
 * 여기서 쿠키를 한 번 더 확인한다. 이게 없으면 게이트를 통과하지 않은 사람도
 * 액션 엔드포인트를 직접 불러 예약을 만들 수 있다.
 */
async function passedGate(): Promise<boolean> {
  const store = await cookies();
  return isValidGateCookie(store.get(GATE_COOKIE)?.value);
}

/** PostgREST: 이름·인자로 맞는 함수가 없다. (마이그레이션 전) */
const FUNCTION_NOT_FOUND = "PGRST202";

type Call = { fn: string; args: Record<string, unknown> };

/**
 * RPC 는 업무 오류도 200 + {"ok": false} 로 돌려준다.
 * 트랜스포트 오류(네트워크/권한)만 error 로 온다.
 *
 * fallback: 새 함수가 아직 DB 에 없을 때(코드가 마이그레이션보다 먼저 배포된 경우) 부를 옛 함수.
 */
async function callRpc(primary: Call, fallback?: Call): Promise<ActionState> {
  if (!(await passedGate())) {
    return { ok: false, message: "세션이 만료되었습니다. 새로고침 후 다시 시도해주세요." };
  }

  let data: RpcResult | null = null;
  try {
    const supabase = createServerClient();
    let res = await supabase.rpc(primary.fn, primary.args);
    if (res.error && fallback && res.error.code === FUNCTION_NOT_FOUND) {
      console.warn(`[${primary.fn}] 새 시그니처 없음 → 옛 함수로 대체. 마이그레이션을 확인하세요.`);
      res = await supabase.rpc(fallback.fn, fallback.args);
    }
    if (res.error) {
      console.error(`[${primary.fn}]`, res.error);
      return { ok: false, message: "서버와 통신하지 못했습니다. 잠시 후 다시 시도해주세요." };
    }
    data = res.data as RpcResult;
  } catch (e) {
    console.error(`[${primary.fn}]`, e);
    return { ok: false, message: "서버와 통신하지 못했습니다. 잠시 후 다시 시도해주세요." };
  }

  if (!data || typeof data !== "object") {
    return { ok: false, message: "처리 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요." };
  }

  if (data.ok) {
    revalidatePath("/");
    return { ok: true, message: "" };
  }

  // 겹침 등으로 실패한 경우, 사용자에게 "새로고침하세요"라고 시키지 않고
  // 앱이 먼저 최신 시간표를 가져다 놓는다.
  const stale = needsRefresh(data.code);
  if (stale) revalidatePath("/");

  return { ok: false, message: messageFor(data), stale, code: data.code };
}

/** 화면이 이미 막지만, 액션은 누구나 부를 수 있으므로 서버에서도 본다. */
function validateSlot(date: string, start: number, end: number): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "날짜가 올바르지 않습니다.";
  if (!Number.isInteger(start) || !Number.isInteger(end)) return "시간을 선택해주세요.";
  if (start % SLOT !== 0 || end % SLOT !== 0) return "예약은 30분 단위로만 가능합니다.";
  if (start < OPEN_MIN || end > CLOSE_MIN) return "운영 시간(09:00–24:00) 안에서만 예약할 수 있습니다.";
  if (end <= start) return "종료 시간이 시작 시간보다 빨라요.";
  return null;
}

function validateName(v: string, label: string): string | null {
  const t = v.trim();
  if (!t) return `${label}을(를) 입력해주세요.`;
  if (t.length > 20) return `${label}은(는) 20자 이내로 입력해주세요.`;
  return null;
}

export async function createReservationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const date = str(formData, "date");
  const start = minute(formData, "startMin");
  const end = minute(formData, "endMin");
  const booker = str(formData, "booker");

  const invalid =
    validateSlot(date, start, end) ??
    validateName(str(formData, "teamName"), "팀 이름") ??
    validateName(booker, "예약자 이름");
  if (invalid) return { ok: false, message: invalid };

  const base = {
    p_team_name: str(formData, "teamName"),
    p_room_id: str(formData, "roomId") || null,
    p_starts_at: isoForMin(date, start),
    p_ends_at: isoForMin(date, end),
    p_memo: str(formData, "memo") || null,
    p_color: color(formData),
  };

  return callRpc(
    { fn: "create_reservation", args: { ...base, p_booked_by: booker.trim() } },
    { fn: "create_reservation", args: base },
  );
}

export async function updateReservationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const date = str(formData, "date");
  const start = minute(formData, "startMin");
  const end = minute(formData, "endMin");

  const invalid = validateSlot(date, start, end);
  if (invalid) return { ok: false, message: invalid };

  return callRpc({
    fn: "update_reservation",
    args: {
      p_reservation_id: str(formData, "reservationId"),
      p_starts_at: isoForMin(date, start),
      p_ends_at: isoForMin(date, end),
      p_memo: str(formData, "memo") || null,
      p_color: color(formData),
    },
  });
}

export async function cancelReservationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const by = str(formData, "canceledBy");
  const invalid = validateName(by, "취소하는 사람 이름");
  if (invalid) return { ok: false, message: invalid };

  const id = str(formData, "reservationId");
  return callRpc(
    { fn: "cancel_reservation_as", args: { p_reservation_id: id, p_canceled_by: by.trim() } },
    { fn: "cancel_reservation", args: { p_reservation_id: id } },
  );
}
