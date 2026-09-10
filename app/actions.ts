"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { GATE_COOKIE, isValidGateCookie } from "@/lib/gate";
import { createServerClient } from "@/lib/supabase";
import { messageFor, needsRefresh, type RpcResult } from "@/lib/errors";
import { TEAM_COLORS } from "@/lib/colors";
import { isoFor } from "@/lib/time";

export type ActionState = {
  ok: boolean;
  message: string;
  /** 실패했지만 시간표를 다시 읽어야 하는 경우(겹침 등) */
  stale?: boolean;
} | null;

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v : "";
}

function hour(fd: FormData, key: string): number {
  return Number.parseInt(str(fd, key), 10);
}

/**
 * 색은 팔레트 키만 통과시킨다.
 * RPC 도 같은 검사를 하지만, 잘못된 값을 굳이 DB 까지 보낼 이유가 없다.
 */
function color(fd: FormData): string | null {
  const v = str(fd, "color");
  return (TEAM_COLORS as readonly string[]).includes(v) ? v : null;
}

/**
 * RPC 는 업무 오류도 200 + {"ok": false} 로 돌려준다.
 * 트랜스포트 오류(네트워크/권한)만 error 로 온다.
 */
/**
 * 미들웨어는 페이지 이동만 막는다. 서버 액션은 POST 라 그 경로를 타지 않으므로
 * 여기서 쿠키를 한 번 더 확인한다. 이게 없으면 게이트를 통과하지 않은 사람도
 * 액션 엔드포인트를 직접 불러 예약을 만들 수 있다.
 */
async function passedGate(): Promise<boolean> {
  const store = await cookies();
  return isValidGateCookie(store.get(GATE_COOKIE)?.value);
}

async function callRpc(fn: string, args: Record<string, unknown>): Promise<ActionState> {
  if (!(await passedGate())) {
    return { ok: false, message: "세션이 만료되었습니다. 새로고침 후 다시 시도해주세요." };
  }

  let data: RpcResult | null = null;
  try {
    const supabase = createServerClient();
    const res = await supabase.rpc(fn, args);
    if (res.error) {
      console.error(`[${fn}]`, res.error);
      return { ok: false, message: "서버와 통신하지 못했습니다. 잠시 후 다시 시도해주세요." };
    }
    data = res.data as RpcResult;
  } catch (e) {
    console.error(`[${fn}]`, e);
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

  return { ok: false, message: messageFor(data), stale };
}

function validateSlot(date: string, startHour: number, endHour: number): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "날짜가 올바르지 않습니다.";
  if (!Number.isInteger(startHour) || !Number.isInteger(endHour)) {
    return "시간을 선택해주세요.";
  }
  if (endHour <= startHour) return "종료 시간이 시작 시간보다 빨라요.";
  return null;
}

export async function createReservationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const date = str(formData, "date");
  const startHour = hour(formData, "startHour");
  const endHour = hour(formData, "endHour");

  const invalid = validateSlot(date, startHour, endHour);
  if (invalid) return { ok: false, message: invalid };

  return callRpc("create_reservation", {
    p_team_name: str(formData, "teamName"),
    p_room_id: str(formData, "roomId") || null,
    p_starts_at: isoFor(date, startHour),
    p_ends_at: isoFor(date, endHour),
    p_memo: str(formData, "memo") || null,
    p_color: color(formData),
  });
}

export async function updateReservationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const date = str(formData, "date");
  const startHour = hour(formData, "startHour");
  const endHour = hour(formData, "endHour");

  const invalid = validateSlot(date, startHour, endHour);
  if (invalid) return { ok: false, message: invalid };

  return callRpc("update_reservation", {
    p_reservation_id: str(formData, "reservationId"),
    p_starts_at: isoFor(date, startHour),
    p_ends_at: isoFor(date, endHour),
    p_memo: str(formData, "memo") || null,
    p_color: color(formData),
  });
}

export async function cancelReservationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return callRpc("cancel_reservation", {
    p_reservation_id: str(formData, "reservationId"),
  });
}
