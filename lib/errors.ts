import { formatOpenKo } from "@/lib/time";

/**
 * RPC 반환값 → 한국어 안내 문구.
 *
 * RPC 는 업무 오류를 raise 하지 않고 {"ok": false, "code": ...} 로 반환한다.
 * (그래야 pin_attempts.fail_count 증가가 롤백되지 않는다 — 003_functions.sql 참고)
 * 여기서 다루지 못한 코드는 예상 밖의 상황이므로 원문을 노출하지 않고 일반 문구로 덮는다.
 */
export type RpcResult =
  | { ok: true; reservation_id?: string; team_id?: string; new_team?: boolean }
  | {
      ok: false;
      code: string;
      retry_after?: number;
      /** NOT_OPEN_YET: 해당 기간이 열리는 시각(ISO). */
      opens_at?: string;
      remaining?: number;
      limit?: number;
      constraint?: string;
    };

const CONSTRAINT_MESSAGES: Record<string, string> = {
  // 운영값 초과는 RPC 가 DURATION_LIMIT 으로 먼저 잡는다. 이 제약에 걸렸다면
  // RPC 를 우회한 경우이므로 DB 천장(12시간)을 넘겼다는 뜻이다.
  max_duration_ceiling: "예약 길이가 너무 깁니다.",
  valid_range: "종료 시간이 시작 시간보다 빠릅니다.",
  slot_aligned: "예약은 30분 단위로만 가능합니다.",
  within_open_hours: "운영 시간(09:00–24:00) 안에서만 예약할 수 있습니다.",
  // 008 의 reservations_not_in_past 트리거
  not_in_past: "이미 지난 시간은 예약할 수 없습니다.",
};

function minutesFrom(seconds: number | undefined): number {
  return Math.max(1, Math.ceil((seconds ?? 0) / 60));
}

export function messageFor(result: Extract<RpcResult, { ok: false }>): string {
  switch (result.code) {
    case "OVERLAP":
      return "방금 다른 팀이 이 시간을 예약했어요.";
    // INVALID_PIN / LOCKED / INVALID_PIN_FORMAT 은 006 이후 서버가 내지 않는다.
    // 배포 직후 예전 탭에서 넘어온 요청이 있을 수 있어 문구만 남겨둔다.
    case "INVALID_PIN":
    case "LOCKED":
    case "INVALID_PIN_FORMAT":
      return "화면이 오래되었습니다. 새로고침 후 다시 시도해주세요.";
    case "WEEK_LIMIT":
      return `이번 주 예약 가능 횟수(${result.limit ?? 2}회)를 모두 사용했습니다.`;
    case "DURATION_LIMIT":
      return `한 번에 최대 ${result.limit ?? 5}시간까지만 예약할 수 있습니다.`;
    case "NOT_OPEN_YET":
      return result.opens_at
        ? `아직 예약 오픈 전입니다. ${formatOpenKo(result.opens_at)}에 열립니다.`
        : `아직 예약 오픈 전입니다. ${minutesFrom(result.retry_after)}분 후 열립니다.`;
    case "ALREADY_STARTED":
      return "이미 시작된 예약은 변경할 수 없습니다.";
    case "ALREADY_CANCELED":
      return "이미 취소된 예약입니다.";
    case "INVALID_TIME":
      return (
        (result.constraint && CONSTRAINT_MESSAGES[result.constraint]) ??
        "예약할 수 없는 시간입니다."
      );
    case "INVALID_BOOKER":
      return "이름을 20자 이내로 입력해주세요.";
    case "INVALID_TEAM_NAME":
      return "팀 이름을 20자 이내로 입력해주세요.";
    case "MEMO_TOO_LONG":
      return "메모는 100자 이내로 입력해주세요.";
    case "INVALID_COLOR":
      return "선택할 수 없는 색입니다.";
    case "NOT_FOUND":
      return "예약을 찾을 수 없습니다. 이미 취소되었을 수 있습니다.";
    case "TEAM_NOT_FOUND":
      return "팀을 찾을 수 없습니다.";
    case "ROOM_NOT_FOUND":
      return "합주실을 찾을 수 없습니다.";
    default:
      return "처리 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.";
  }
}

/** 이 오류가 났을 때 시간표를 다시 읽어야 하는가. */
export function needsRefresh(code: string): boolean {
  return code === "OVERLAP" || code === "NOT_FOUND" || code === "ALREADY_CANCELED";
}
