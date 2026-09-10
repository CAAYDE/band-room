"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelReservationAction,
  createReservationAction,
  updateReservationAction,
  type ActionState,
} from "@/app/actions";
import {
  CLOSE_HOUR,
  MAX_DURATION_HOURS,
  formatHour,
  formatRangeKo,
  isoFor,
  toKST,
  weekdayKo,
} from "@/lib/time";
import {
  COLOR_LABELS,
  DEFAULT_COLOR,
  TEAM_COLORS,
  normalizeColor,
  swatchClass,
  type TeamColor,
} from "@/lib/colors";
import type { Reservation } from "@/lib/supabase";

const TEAM_NAME_KEY = "band-room:team-name";

export type SheetState =
  | { mode: "create"; date: string; hour: number; occupied: number[] }
  | { mode: "detail"; reservation: Reservation }
  | { mode: "edit"; reservation: Reservation; date: string; occupied: number[] }
  | null;

type Props = {
  state: SheetState;
  roomId: string;
  /** settings.max_duration_hours. 종료 시각 선택지의 상한. */
  maxDurationHours: number;
  /**
   * 낙관적 반영 중에는 시트를 감추기만 한다. 언마운트하면 입력값과
   * useActionState 가 날아가서, 실패했을 때 쓰던 내용을 되살릴 수 없다.
   */
  hidden: boolean;
  onClose: () => void;
  onEdit: (reservation: Reservation) => void;
  /** 제출 직후 시간표를 먼저 바꾼다. */
  onOptimistic: (draft: Reservation | null, removeId: string | null) => void;
  /** 서버가 거절했다. 되돌린다. */
  onOptimisticFail: (draftId: string | null, removeId: string | null) => void;
};

/** 모바일에서는 바텀시트, PC 에서는 가운데 모달. */
export default function BookingSheet({
  state,
  roomId,
  maxDurationHours,
  hidden,
  onClose,
  onEdit,
  onOptimistic,
  onOptimisticFail,
}: Props) {
  if (!state) return null;
  return (
    <div
      className={`fixed inset-0 z-50 flex items-end justify-center sm:items-center ${
        hidden ? "hidden" : ""
      }`}
      role="dialog"
      aria-modal="true"
    >
      <button
        aria-label="닫기"
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
        tabIndex={-1}
      />
      {/* max-h 를 dvh 로 잡아야 모바일 키보드가 올라와도 제출 버튼이 잘리지 않는다. */}
      <div className="relative w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-2xl bg-white shadow-xl sm:rounded-2xl dark:bg-neutral-900">
        <div className="p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {state.mode === "detail" ? (
            <DetailPanel
              reservation={state.reservation}
              onClose={onClose}
              onOptimistic={onOptimistic}
              onOptimisticFail={onOptimisticFail}
              onEdit={onEdit}
            />
          ) : (
            <BookingForm
              state={state}
              roomId={roomId}
              maxDurationHours={maxDurationHours}
              onClose={onClose}
              onOptimistic={onOptimistic}
              onOptimisticFail={onOptimisticFail}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Header({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      {sub ? <p className="mt-0.5 text-sm text-neutral-500">{sub}</p> : null}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-neutral-600 dark:text-neutral-400">
        {label}
      </span>
      {children}
    </label>
  );
}

const inputClass =
  "w-full min-h-11 rounded-lg border border-neutral-300 bg-white px-3 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:focus:border-neutral-300";

function Message({ state }: { state: ActionState }) {
  if (!state || state.ok) return null;
  return (
    <p
      role="alert"
      className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
    >
      {state.message}
    </p>
  );
}

// ---------------------------------------------------------------------------

function BookingForm({
  state,
  roomId,
  maxDurationHours,
  onClose,
  onOptimistic,
  onOptimisticFail,
}: {
  state: Exclude<SheetState, null> & { mode: "create" | "edit" };
  roomId: string;
  maxDurationHours: number;
  onClose: () => void;
  onOptimistic: (draft: Reservation | null, removeId: string | null) => void;
  onOptimisticFail: (draftId: string | null, removeId: string | null) => void;
}) {
  const isEdit = state.mode === "edit";
  const action = isEdit ? updateReservationAction : createReservationAction;
  const [result, formAction, pending] = useActionState<ActionState, FormData>(action, null);
  // 되돌릴 때 무엇을 되돌릴지 기억해둔다.
  const inFlight = useRef<{ draftId: string; removeId: string | null } | null>(null);

  // 브라우저 로컬 시각이 아니라 KST 로 읽는다.
  const initialStart = isEdit
    ? toKST(state.reservation.starts_at).getHours()
    : (state as { hour: number }).hour;
  const initialEndRaw = isEdit ? toKST(state.reservation.ends_at).getHours() : 0;
  const initialEnd = isEdit ? (initialEndRaw === 0 ? 24 : initialEndRaw) : 0;

  const [startHour, setStartHour] = useState(initialStart);
  const [endHour, setEndHour] = useState(initialEnd || Math.min(initialStart + 2, CLOSE_HOUR));
  const [teamName, setTeamName] = useState(isEdit ? state.reservation.team_name : "");
  // React 19 는 form action 이 끝나면 비제어 입력을 리셋한다. 겹침으로 실패했을 때
  // 사용자가 쓰던 메모가 날아가면 안 되므로 전부 제어 컴포넌트로 둔다.
  const [memo, setMemo] = useState(isEdit ? (state.reservation.memo ?? "") : "");
  const [color, setColor] = useState<TeamColor>(
    isEdit ? normalizeColor(state.reservation.team_color) : DEFAULT_COLOR,
  );
  const nameLoaded = useRef(false);

  // 다음 예약 때 다시 치지 않도록 팀 이름을 기억한다.
  useEffect(() => {
    if (isEdit || nameLoaded.current) return;
    nameLoaded.current = true;
    try {
      const saved = localStorage.getItem(TEAM_NAME_KEY);
      if (saved) setTeamName(saved);
    } catch {
      /* 시크릿 모드 등에서 접근이 막힐 수 있다. 무시한다. */
    }
  }, [isEdit]);

  useEffect(() => {
    if (!result) return;

    if (result.ok) {
      try {
        if (teamName.trim()) localStorage.setItem(TEAM_NAME_KEY, teamName.trim());
      } catch {
        /* 무시 */
      }
      inFlight.current = null;
      onClose();
      return;
    }

    // 거절당했다. 미리 그려둔 블록을 걷어내고 시트를 다시 띄운다.
    // 입력값은 제어 컴포넌트라 그대로 남아 있다.
    const f = inFlight.current;
    if (f) {
      inFlight.current = null;
      onOptimisticFail(f.draftId, f.removeId);
    }
  }, [result, onClose, onOptimisticFail, teamName]);

  /** 시작 시각 이후 처음 막혀 있는 시간까지만 종료 시각으로 고를 수 있다. */
  const endOptions = useMemo(() => {
    const blocked = new Set(state.occupied);
    const limit = maxDurationHours > 0 ? maxDurationHours : MAX_DURATION_HOURS;
    const out: number[] = [];
    for (let h = startHour + 1; h <= Math.min(startHour + limit, CLOSE_HOUR); h++) {
      out.push(h);
      if (blocked.has(h)) break;
    }
    return out;
  }, [startHour, state.occupied, maxDurationHours]);

  useEffect(() => {
    if (endOptions.length && !endOptions.includes(endHour)) setEndHour(endOptions[0]);
  }, [endOptions, endHour]);

  const startOptions = useMemo(() => {
    const blocked = new Set(state.occupied);
    const out: number[] = [];
    for (let h = 9; h < CLOSE_HOUR; h++) if (!blocked.has(h) || h === initialStart) out.push(h);
    return out;
  }, [state.occupied, initialStart]);

  const date = state.date;

  /**
   * 제출 직전에 "이렇게 될 것"을 만들어 시간표에 먼저 얹는다.
   * 서버가 매길 진짜 id 는 아직 없으므로 임시 id 를 붙이고,
   * 서버 데이터가 도착하면 room/시각/팀이름으로 짝을 맞춰 걷어낸다.
   */
  const buildDraft = (fd: FormData): Reservation => ({
    id: `draft-${Date.now()}`,
    room_id: roomId,
    team_id: "",
    team_name: String(fd.get("teamName") ?? "").trim(),
    starts_at: isoFor(date, Number(fd.get("startHour"))),
    ends_at: isoFor(date, Number(fd.get("endHour"))),
    memo: String(fd.get("memo") ?? "").trim() || null,
    created_at: new Date().toISOString(),
    team_color: String(fd.get("color") ?? DEFAULT_COLOR),
  });

  const handleSubmit = (fd: FormData) => {
    const draft = buildDraft(fd);
    // 수정이면 원래 블록을 감추고 새 위치에 그린다.
    const removeId = isEdit ? state.reservation.id : null;
    inFlight.current = { draftId: draft.id, removeId };
    onOptimistic(draft, removeId);
    formAction(fd);
  };

  return (
    <form action={handleSubmit} className="space-y-4">
      <Header
        title={isEdit ? "예약 수정" : "예약하기"}
        sub={`${date.slice(5).replace("-", "/")}(${weekdayKo(new Date(`${date}T00:00:00+09:00`))})`}
      />

      <input type="hidden" name="date" value={date} />
      <input type="hidden" name="roomId" value={roomId} />
      {isEdit ? <input type="hidden" name="reservationId" value={state.reservation.id} /> : null}

      <Field label="팀 이름">
        <input
          name="teamName"
          value={teamName}
          onChange={(e) => setTeamName(e.target.value)}
          required
          maxLength={20}
          readOnly={isEdit}
          autoComplete="off"
          className={`${inputClass} ${isEdit ? "opacity-60" : ""}`}
          placeholder="예: 검정치마"
        />
      </Field>

      <div className="flex items-end gap-2">
        <Field label="시작">
          <select
            name="startHour"
            value={startHour}
            onChange={(e) => setStartHour(Number(e.target.value))}
            className={inputClass}
          >
            {startOptions.map((h) => (
              <option key={h} value={h}>
                {formatHour(h)}
              </option>
            ))}
          </select>
        </Field>
        <span className="pb-2.5 text-neutral-400">–</span>
        <Field label="종료">
          <select
            name="endHour"
            value={endHour}
            onChange={(e) => setEndHour(Number(e.target.value))}
            className={inputClass}
          >
            {endOptions.map((h) => (
              <option key={h} value={h}>
                {formatHour(h)}
              </option>
            ))}
          </select>
        </Field>
      </div>

      {!isEdit ? (
        <p className="-mt-1 text-xs text-neutral-500">
          처음 쓰는 팀 이름이면 새 팀으로 만들어집니다.
        </p>
      ) : null}

      <Field label="메모 (선택)">
        <input
          name="memo"
          maxLength={100}
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          className={inputClass}
          placeholder="예: 정기공연 연습"
        />
      </Field>

      {/* 색은 팀 전체에 적용된다. 같은 이름으로 예약하는 사람은 모두 같은 색을 쓴다. */}
      <fieldset>
        <legend className="mb-1 block text-sm font-medium text-neutral-600 dark:text-neutral-400">
          팀 색깔
        </legend>
        <input type="hidden" name="color" value={color} />
        <div className="flex flex-wrap gap-2">
          {TEAM_COLORS.map((c) => {
            const selected = c === color;
            return (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                aria-label={COLOR_LABELS[c]}
                aria-pressed={selected}
                className={`h-11 w-11 rounded-lg transition-transform ${swatchClass(c)} ${
                  selected
                    ? "scale-105 ring-2 ring-neutral-900 ring-offset-2 dark:ring-white dark:ring-offset-neutral-900"
                    : "opacity-70 hover:opacity-100"
                }`}
              />
            );
          })}
        </div>
        <p className="mt-1.5 text-xs text-neutral-500">
          이 팀의 모든 예약에 적용됩니다.
        </p>
      </fieldset>

      <Message state={result} />

      <div className="flex gap-2 pt-1">
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 flex-1 rounded-lg border border-neutral-300 font-medium dark:border-neutral-700"
        >
          닫기
        </button>
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 flex-[2] rounded-lg bg-neutral-900 font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        >
          {pending ? "처리 중…" : isEdit ? "수정하기" : "예약하기"}
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------

function DetailPanel({
  reservation,
  onClose,
  onEdit,
  onOptimistic,
  onOptimisticFail,
}: {
  reservation: Reservation;
  onClose: () => void;
  onEdit: (reservation: Reservation) => void;
  onOptimistic: (draft: Reservation | null, removeId: string | null) => void;
  onOptimisticFail: (draftId: string | null, removeId: string | null) => void;
}) {
  const [result, formAction, pending] = useActionState<ActionState, FormData>(
    cancelReservationAction,
    null,
  );
  const [confirming, setConfirming] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!result) return;
    if (result.ok) {
      inFlight.current = false;
      onClose();
      return;
    }
    if (inFlight.current) {
      inFlight.current = false;
      // 취소가 거절됐다. 감춰둔 블록을 되살리고 시트를 다시 띄운다.
      onOptimisticFail(null, reservation.id);
    }
  }, [result, onClose, onOptimisticFail, reservation.id]);

  const handleCancel = (fd: FormData) => {
    inFlight.current = true;
    onOptimistic(null, reservation.id);
    formAction(fd);
  };

  const starts = new Date(reservation.starts_at);
  const started = starts.getTime() <= Date.now();

  return (
    <div className="space-y-4">
      <Header
        title={reservation.team_name}
        sub={formatRangeKo(starts, new Date(reservation.ends_at))}
      />

      {reservation.memo ? (
        <p className="rounded-lg bg-neutral-100 px-3 py-2 text-sm dark:bg-neutral-800">
          {reservation.memo}
        </p>
      ) : null}

      {started ? (
        <p className="text-sm text-neutral-500">이미 시작된 예약은 변경할 수 없습니다.</p>
      ) : !confirming ? (
        <div className="flex gap-2">
          <button
            onClick={() => onEdit(reservation)}
            className="min-h-11 flex-1 rounded-lg bg-neutral-900 font-medium text-white dark:bg-white dark:text-neutral-900"
          >
            수정하기
          </button>
          <button
            onClick={() => setConfirming(true)}
            className="min-h-11 flex-1 rounded-lg border border-red-300 font-medium text-red-600 dark:border-red-800 dark:text-red-400"
          >
            예약 취소
          </button>
        </div>
      ) : (
        <form action={handleCancel} className="space-y-3">
          <input type="hidden" name="reservationId" value={reservation.id} />
          {/*
            PIN 대신 확인 문구를 둔다. 누구 예약을 언제 지우는지 눈으로 확인하고
            누르게 하는 것이 목적이라, 팀 이름과 시간을 문장 안에 그대로 박아둔다.
          */}
          <p className="rounded-lg bg-red-50 px-3 py-2.5 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
            <strong>{reservation.team_name}</strong>의{" "}
            {formatRangeKo(starts, new Date(reservation.ends_at))} 예약을 취소합니다.
            <br />
            맞습니까?
          </p>
          <Message state={result} />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="min-h-11 flex-1 rounded-lg border border-neutral-300 font-medium dark:border-neutral-700"
            >
              뒤로
            </button>
            <button
              type="submit"
              disabled={pending}
              className="min-h-11 flex-1 rounded-lg bg-red-600 font-medium text-white disabled:opacity-50"
            >
              {pending ? "취소 중…" : "예약 취소"}
            </button>
          </div>
        </form>
      )}

      {started ? (
        <button
          onClick={onClose}
          className="min-h-11 w-full rounded-lg border border-neutral-300 font-medium dark:border-neutral-700"
        >
          닫기
        </button>
      ) : null}
    </div>
  );
}
