"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelReservationAction,
  createReservationAction,
  updateReservationAction,
  type ActionState,
} from "@/app/actions";
import {
  MAX_DURATION_HOURS,
  formatOpenKo,
  formatRangeKo,
  isoForMin,
  minuteOfDay,
  minuteRange,
  weekdayKo,
  ymd,
} from "@/lib/time";
import {
  CLOSE_MIN,
  SLOT,
  SLOT_STARTS,
  durationChoices,
  firstConflict,
  formatDuration,
  formatDurationShort,
  formatMin,
  isFree,
  maxFreeEnd,
  pickDuration,
  suggestAlternatives,
  type Busy,
} from "@/lib/slots";
import {
  PERSON_NAME_MAX,
  isMine,
  isSolo,
  rememberBooker,
  rememberBooking,
  soloOwner,
  soloTeamName,
  useMe,
} from "@/lib/me";
import {
  COLOR_LABELS,
  DEFAULT_COLOR,
  TEAM_COLORS,
  normalizeColor,
  swatchClass,
  type TeamColor,
} from "@/lib/colors";
import type { Reservation, TeamInfo } from "@/lib/supabase";

export type SheetState =
  | { mode: "create"; date: string; start: number }
  | { mode: "detail"; reservation: Reservation }
  | { mode: "edit"; reservation: Reservation; date: string }
  | null;

type Props = {
  state: SheetState;
  roomId: string;
  /** settings.max_duration_hours. 길이 칩의 상한. */
  maxDurationHours: number;
  /**
   * 그날 이미 잡힌 예약 (서버 데이터 기준, 수정 중인 자기 자신은 뺀 것).
   * 시트가 열려 있는 동안에도 갱신된다 — 다른 사람이 방금 잡은 시간이 바로 반영된다.
   */
  busy: Busy[];
  teams: TeamInfo[];
  /** 서버 시각 − 브라우저 시각. 카운트다운과 "지난 시간" 판정을 서버 기준으로 맞춘다. */
  skewMs: number;
  /** 그 날짜의 예약 오픈 시각. 이미 열렸으면 과거 시각. */
  opensAtMs: number | null;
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
export default function BookingSheet(props: Props) {
  const { state, hidden, onClose } = props;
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
              onOptimistic={props.onOptimistic}
              onOptimisticFail={props.onOptimisticFail}
              onEdit={props.onEdit}
            />
          ) : (
            // key: 다른 칸을 누르면 입력 상태를 새로 시작한다.
            <BookingForm
              key={state.mode === "edit" ? `e-${state.reservation.id}` : `c-${state.date}-${state.start}`}
              {...props}
              state={state}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Header({ title, sub }: { title: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="mb-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      {sub ? <p className="mt-0.5 text-sm text-neutral-500">{sub}</p> : null}
    </div>
  );
}

function Label({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label
      htmlFor={htmlFor}
      className="mb-1.5 block text-sm font-medium text-neutral-600 dark:text-neutral-400"
    >
      {children}
    </label>
  );
}

const inputClass =
  "w-full min-h-11 rounded-lg border border-neutral-300 bg-white px-3 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:focus:border-neutral-300";

function chipClass(selected: boolean, disabled = false): string {
  // 고른 길이가 (방금 다른 예약 때문에) 막혔으면, 무엇을 골랐는지는 보이게 남긴다.
  if (disabled && selected) {
    return "min-h-11 rounded-lg border-2 border-red-400 px-3 text-sm font-medium text-red-600 line-through dark:border-red-700 dark:text-red-400";
  }
  if (disabled) {
    return "min-h-11 rounded-lg border border-neutral-200 px-3 text-sm text-neutral-300 line-through dark:border-neutral-800 dark:text-neutral-600";
  }
  return `min-h-11 rounded-lg border px-3 text-sm font-medium ${
    selected
      ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
      : "border-neutral-300 active:bg-neutral-100 dark:border-neutral-700 dark:active:bg-neutral-800"
  }`;
}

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

function dateLabel(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${m}/${d}(${weekdayKo(new Date(`${date}T00:00:00+09:00`))})`;
}

/** 남은 시간: 1시간 넘으면 "2시간 13분", 아니면 "12:05" */
function formatRemain(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}시간 ${m}분`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** 오픈까지 이보다 많이 남았으면 서버에 보내지 않고 화면에서 "아직 안 열림"을 알린다. */
const EARLY_LOCAL_MS = 3_000;

/**
 * 서버 기준 현재 시각. 오픈 전에는 카운트다운을 위해 0.5초마다, 아니면 30초마다 갱신한다.
 */
function useServerClock(skewMs: number, fast: boolean): number {
  const [now, setNow] = useState(() => Date.now() + skewMs);
  useEffect(() => {
    setNow(Date.now() + skewMs);
    const id = setInterval(() => setNow(Date.now() + skewMs), fast ? 500 : 30_000);
    return () => clearInterval(id);
  }, [skewMs, fast]);
  return now;
}

// ---------------------------------------------------------------------------

function BookingForm({
  state,
  roomId,
  maxDurationHours,
  busy,
  teams,
  skewMs,
  opensAtMs,
  onClose,
  onOptimistic,
  onOptimisticFail,
}: Props & { state: Exclude<SheetState, null> & { mode: "create" | "edit" } }) {
  const isEdit = state.mode === "edit";
  const editing = isEdit ? state.reservation : null;
  const date = state.date;
  const me = useMe();

  const action = isEdit ? updateReservationAction : createReservationAction;
  const [result, formAction, pending] = useActionState<ActionState, FormData>(action, null);
  // 되돌릴 때 무엇을 되돌릴지 기억해둔다.
  const inFlight = useRef<{ draftId: string; removeId: string | null } | null>(null);

  const maxDur = (maxDurationHours > 0 ? maxDurationHours : MAX_DURATION_HOURS) * 60;
  const [initStart, initEnd] = editing
    ? minuteRange(editing.starts_at, editing.ends_at)
    : [(state as { start: number }).start, 0];
  const initDur = editing ? initEnd - initStart : 0;

  // --- 시간 ---------------------------------------------------------------
  const [start, setStart] = useState(initStart);
  // 새 예약은 2시간을 기본으로 (댓글 데이터에서 가장 흔했다). 안 들어가면 들어가는 만큼.
  const [dur, setDur] = useState<number>(
    () => initDur || (pickDuration(durationChoices(busy, initStart, maxDur), 120) ?? 60),
  );
  const end = start + dur;

  // --- 누가 -----------------------------------------------------------------
  // 시트는 사용자가 칸을 누른 뒤에 열리므로 me 는 이미 localStorage 값이다.
  const recentTeams = me.names.filter((n) => !isSolo(n));
  const [solo, setSolo] = useState(editing ? isSolo(editing.team_name) : isSolo(me.names[0] ?? ""));
  const [teamName, setTeamName] = useState(editing ? editing.team_name : (recentTeams[0] ?? ""));
  const [booker, setBooker] = useState(
    editing ? (editing.booked_by ?? "") : solo ? soloOwner(me.names[0] ?? "") || me.booker : me.booker,
  );
  // React 19 는 form action 이 끝나면 비제어 입력을 리셋한다. 겹침으로 실패했을 때
  // 쓰던 메모가 날아가면 안 되므로 전부 제어 컴포넌트로 둔다.
  const [memo, setMemo] = useState(editing?.memo ?? "");

  const teamColors = useMemo(() => new Map(teams.map((t) => [t.name, t.color])), [teams]);
  // 팀 이름 추천은 이 기기에서 예약한 팀만 (localStorage). 다른 사람·다른 기기의 팀 이름은 띄우지 않는다.
  // 다른 팀 이름도 직접 치면 그대로 쓸 수 있다.
  const teamOptions = recentTeams;
  const effectiveTeam = editing
    ? editing.team_name
    : solo
      ? booker.trim()
        ? soloTeamName(booker)
        : ""
      : teamName.trim();
  const isNewTeam = !editing && !solo && !!effectiveTeam && !teamColors.has(effectiveTeam);

  // 색: 새 팀일 때만 고른다. 기존 팀은 수정 화면에서 접어둔 곳에서만 바꾼다.
  const originalColor = normalizeColor(
    editing ? editing.team_color : (teamColors.get(effectiveTeam) ?? DEFAULT_COLOR),
  );
  const [color, setColor] = useState<TeamColor>(originalColor);
  const sendColor = isNewTeam || (isEdit && color !== originalColor) ? color : "";

  // --- 시각 판정 ------------------------------------------------------------
  const preOpenNow = opensAtMs !== null && Date.now() + skewMs < opensAtMs;
  const now = useServerClock(skewMs, preOpenNow);
  const preOpen = opensAtMs !== null && now < opensAtMs;
  const today = ymd(new Date(now));
  // 이보다 늦은 시각에만 시작할 수 있다 (DB 가 starts_at <= now 를 거절한다).
  const nowMin = date < today ? CLOSE_MIN : date === today ? minuteOfDay(now) : -1;
  const earliestStart = SLOT_STARTS.find((s) => s > nowMin) ?? CLOSE_MIN;

  const startOptions = useMemo(() => {
    const out = SLOT_STARTS.filter(
      (s) => (s > nowMin && isFree(busy, s, s + SLOT)) || (isEdit && s === initStart),
    );
    // 방금 다른 사람이 잡아서 막혔더라도, 지금 고른 값은 목록에 남아 있어야 select 가 비지 않는다.
    if (!out.includes(start)) out.push(start);
    return out.sort((a, b) => a - b);
  }, [busy, nowMin, isEdit, initStart, start]);

  const choices = durationChoices(busy, start, maxDur, isEdit ? initDur : undefined);
  const { blocker } = maxFreeEnd(busy, start, maxDur);
  const conflict = firstConflict(busy, start, end);
  const startPassed = start <= nowMin;
  const alternatives = conflict
    ? suggestAlternatives(busy, start, dur, { notBefore: earliestStart })
    : [];

  const changeStart = (s: number) => {
    setStart(s);
    // 지금 길이가 안 들어가면 그 이하에서 가장 긴 것으로. 화면에 바로 보이니 몰래 바뀌는 게 아니다.
    const p = pickDuration(durationChoices(busy, s, maxDur, isEdit ? initDur : undefined), dur);
    if (p !== null) setDur(p);
  };

  const applyAlternative = (a: { start: number; end: number }) => {
    setStart(a.start);
    setDur(a.end - a.start);
  };

  // --- 제출 -----------------------------------------------------------------
  useEffect(() => {
    if (!result) return;

    if (result.ok) {
      // 새 예약만 "이 기기의 팀"으로 기억한다. 수정은 남의 예약일 수도 있다 (누구나 수정 가능).
      // 수정한 팀을 기억하면 그 뒤로 그 팀 예약이 전부 "내 예약"으로 보이고 조율 안내가 사라진다.
      if (!isEdit) rememberBooking(effectiveTeam, booker);
      inFlight.current = null;
      onClose();
      return;
    }

    // 거절당했다. 미리 그려둔 블록을 걷어내고 시트를 다시 띄운다.
    // 입력값은 제어 컴포넌트라 그대로 남아 있다. 겹침이면 busy 가 새로 와서 대안이 뜬다.
    const f = inFlight.current;
    if (f) {
      inFlight.current = null;
      onOptimisticFail(f.draftId, f.removeId);
    }
    // effectiveTeam/booker 는 결과가 왔을 때의 값을 쓰면 된다. 의존성에 넣으면
    // 입력할 때마다 이 효과가 다시 돌아 성공 처리가 반복된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  /**
   * 제출 직전에 "이렇게 될 것"을 만들어 시간표에 먼저 얹는다.
   * 서버가 매길 진짜 id 는 아직 없으므로 임시 id 를 붙이고,
   * 서버 데이터가 도착하면 room/시각/팀이름으로 짝을 맞춰 걷어낸다.
   */
  const buildDraft = (): Reservation => ({
    id: `draft-${Date.now()}`,
    room_id: roomId,
    team_id: "",
    team_name: effectiveTeam,
    starts_at: isoForMin(date, start),
    ends_at: isoForMin(date, end),
    memo: memo.trim() || null,
    created_at: new Date().toISOString(),
    team_color: sendColor || originalColor,
    booked_by: editing ? editing.booked_by : booker.trim() || null,
  });

  // 오픈 전에도 버튼은 누를 수 있다. 열렸는지는 서버(DB 시각)가 판정한다.
  // 다만 아직 한참 남았으면 서버에 보내지 않고 여기서 안내한다 (오픈 직전 연타가 서버에 쌓이지 않게).
  // 마지막 EARLY_LOCAL_MS 안쪽과 그 뒤는 무조건 서버로 보낸다. 이 시계 보정이 조금 어긋나도
  // 정각에 누른 요청이 화면 쪽에서 막히는 일은 없다.
  const [earlyMsg, setEarlyMsg] = useState<string | null>(null);
  const notOpenMsg =
    earlyMsg ?? (result && !result.ok && result.code === "NOT_OPEN_YET" ? result.message : null);

  const handleSubmit = (fd: FormData) => {
    const clientNow = Date.now() + skewMs;
    if (opensAtMs !== null && opensAtMs - clientNow > EARLY_LOCAL_MS) {
      // 남은 시간은 바로 아래 카운트다운이 계속 보여준다.
      setEarlyMsg(`아직 안 열렸어요. ${formatOpenKo(opensAtMs)}에 다시 눌러주세요.`);
      return;
    }
    setEarlyMsg(null);
    // 열리기 직전에 누른 것은 시간표에 미리 그리지 않는다. 거절되면 블록이 나타났다 사라져 헷갈린다.
    if (opensAtMs !== null && clientNow < opensAtMs) {
      inFlight.current = null;
      formAction(fd);
      return;
    }
    const draft = buildDraft();
    // 수정이면 원래 블록을 감추고 새 위치에 그린다.
    const removeId = editing ? editing.id : null;
    inFlight.current = { draftId: draft.id, removeId };
    onOptimistic(draft, removeId);
    formAction(fd);
  };

  const missingWho = !isEdit && (!effectiveTeam || !booker.trim());
  // preOpen 은 막지 않는다 (위 handleSubmit 참고).
  const blocked = pending || !!conflict || startPassed || missingWho || dur <= 0;

  let submitLabel = isEdit ? "수정하기" : "예약하기";
  if (pending) submitLabel = "처리 중…";

  return (
    <form action={handleSubmit} className="space-y-5">
      <Header title={isEdit ? "예약 수정" : "예약하기"} sub={dateLabel(date)} />

      <input type="hidden" name="date" value={date} />
      <input type="hidden" name="roomId" value={roomId} />
      <input type="hidden" name="startMin" value={start} />
      <input type="hidden" name="endMin" value={end} />
      <input type="hidden" name="teamName" value={effectiveTeam} />
      <input type="hidden" name="booker" value={booker.trim()} />
      <input type="hidden" name="color" value={sendColor} />
      {editing ? <input type="hidden" name="reservationId" value={editing.id} /> : null}

      {preOpen && opensAtMs ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <strong>{formatOpenKo(opensAtMs)}</strong>에 열려요. 미리 채워 두고 그때 예약하기를
          누르세요. 서버 시각으로 정각부터 바로 접수돼요.
        </p>
      ) : null}

      {/* ---------------- 시간 ---------------- */}
      <section>
        <div className="mb-3 flex items-end gap-3">
          <div className="w-32 shrink-0">
            <Label htmlFor="start">시작</Label>
            <select
              id="start"
              value={start}
              onChange={(e) => changeStart(Number(e.target.value))}
              className={inputClass}
            >
              {startOptions.map((m) => (
                <option key={m} value={m}>
                  {formatMin(m)}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0 pb-1.5">
            <div className="text-xl font-bold tabular-nums leading-tight">
              {formatMin(start)} – {formatMin(end)}
            </div>
            <div className="text-xs text-neutral-500">{formatDuration(dur)}</div>
          </div>
        </div>

        <Label>얼마나 쓰나요?</Label>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="사용 시간">
          {choices.map((c) => (
            <button
              key={c.minutes}
              type="button"
              disabled={!c.ok}
              aria-pressed={c.minutes === dur}
              onClick={() => setDur(c.minutes)}
              className={chipClass(c.minutes === dur, !c.ok)}
            >
              {formatDurationShort(c.minutes)}
            </button>
          ))}
        </div>

        {conflict ? (
          <div
            role="alert"
            className="mt-3 rounded-lg bg-red-50 px-3 py-2.5 text-sm text-red-800 dark:bg-red-950 dark:text-red-200"
          >
            <p>
              {formatMin(Math.max(conflict.start, start))}부터 <strong>{conflict.label}</strong>{" "}
              예약과 겹쳐요.
            </p>
            {alternatives.length ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {alternatives.map((a) => (
                  <button
                    key={a.start}
                    type="button"
                    onClick={() => applyAlternative(a)}
                    className="min-h-11 rounded-lg border border-red-300 bg-white px-3 font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-200"
                  >
                    {formatMin(a.start)}–{formatMin(a.end)}로 바꾸기
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-xs">이 날은 같은 길이로 비는 시간이 없어요. 길이를 줄여 보세요.</p>
            )}
          </div>
        ) : blocker ? (
          <p className="mt-2 text-xs text-neutral-500">
            {formatMin(blocker.start)}부터 {blocker.label} 예약이 있어요.
          </p>
        ) : null}

        {startPassed && !conflict ? (
          <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
            이미 지난 시각이에요. 시작 시각을 바꿔 주세요.
          </p>
        ) : null}
      </section>

      {/* ---------------- 누가 ---------------- */}
      {editing ? (
        <section className="rounded-lg bg-neutral-100 px-3 py-2.5 text-sm dark:bg-neutral-800">
          <span className="font-semibold">{solo ? soloOwner(editing.team_name) : editing.team_name}</span>
          {solo ? <span className="ml-1.5 text-neutral-500">개인연습</span> : null}
          {editing.booked_by ? (
            <span className="ml-1.5 text-neutral-500">· 예약자 {editing.booked_by}</span>
          ) : null}
        </section>
      ) : (
        <section className="space-y-3">
          <div>
            <Label>누가 쓰나요?</Label>
            <div className="flex flex-wrap gap-1.5">
              {recentTeams.slice(0, 4).map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={!solo && teamName === n}
                  onClick={() => {
                    setSolo(false);
                    setTeamName(n);
                  }}
                  className={chipClass(!solo && teamName === n)}
                >
                  {n}
                </button>
              ))}
              <button
                type="button"
                aria-pressed={solo}
                onClick={() => setSolo(true)}
                className={chipClass(solo)}
              >
                개인연습
              </button>
              {recentTeams.length ? (
                <button
                  type="button"
                  aria-pressed={!solo && !recentTeams.includes(teamName)}
                  onClick={() => {
                    setSolo(false);
                    setTeamName("");
                  }}
                  className={chipClass(!solo && !recentTeams.includes(teamName))}
                >
                  + 다른 팀
                </button>
              ) : null}
            </div>
          </div>

          {!solo && (!recentTeams.length || !recentTeams.includes(teamName)) ? (
            <div>
              <Label htmlFor="team">팀 이름</Label>
              <input
                id="team"
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                maxLength={20}
                autoComplete="off"
                list="team-names"
                className={inputClass}
                placeholder="예: JPOP 연공"
              />
              <datalist id="team-names">
                {teamOptions.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              {isNewTeam ? (
                <p className="mt-1 text-xs text-neutral-500">처음 보는 이름이라 새 팀으로 만들어져요.</p>
              ) : null}
            </div>
          ) : null}

          <div>
            <Label htmlFor="booker">{solo ? "이름" : "예약자 (내 이름)"}</Label>
            <input
              id="booker"
              value={booker}
              onChange={(e) => setBooker(e.target.value)}
              maxLength={PERSON_NAME_MAX}
              autoComplete="name"
              className={inputClass}
              placeholder="예: 이후영"
            />
            <p className="mt-1 text-xs text-neutral-500">
              {solo
                ? `시간표에 "${booker.trim() || "이름"} · 개인연습"으로 보여요.`
                : "시간 조율이 필요할 때 연락할 수 있게 예약에 표시돼요."}
            </p>
          </div>
        </section>
      )}

      {/* ---------------- 색 ---------------- */}
      {isNewTeam ? (
        <ColorPicker color={color} onChange={setColor} />
      ) : isEdit && !solo ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-neutral-500">팀 색깔 바꾸기</summary>
          <div className="mt-2">
            <ColorPicker color={color} onChange={setColor} />
          </div>
        </details>
      ) : null}

      <div>
        <Label htmlFor="memo">메모 (선택)</Label>
        <input
          id="memo"
          name="memo"
          maxLength={100}
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          className={inputClass}
          placeholder="예: 악기 대여, 끝나고 원상복구"
        />
      </div>

      {/* "아직 안 열림"은 버튼 바로 위(하단 고정 영역)에 띄운다. 여기는 스크롤 아래라 눌러도 안 보인다. */}
      {notOpenMsg ? null : <Message state={result} />}

      {/*
        제출 버튼은 시트 아래에 붙여 둔다. 대안 시간을 누르거나 오픈 카운트다운을 기다리는 동안
        스크롤하지 않고 바로 누를 수 있어야 한다 (오픈 직후 몇 초가 승부다).
      */}
      <div className="sticky bottom-0 -mx-5 -mb-5 border-t border-neutral-200 bg-white px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3 dark:border-neutral-800 dark:bg-neutral-900">
        {notOpenMsg ? (
          <p
            role="alert"
            className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-center text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
          >
            {notOpenMsg}
          </p>
        ) : null}
        {preOpen && opensAtMs ? (
          <p className="mb-2 text-center text-xs tabular-nums text-amber-700 dark:text-amber-300">
            {formatRemain(opensAtMs - now)} 후 열림
          </p>
        ) : null}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 flex-1 rounded-lg border border-neutral-300 font-medium dark:border-neutral-700"
          >
            닫기
          </button>
          <button
            type="submit"
            disabled={blocked}
            className="min-h-11 flex-[2] rounded-lg bg-neutral-900 font-medium tabular-nums text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            {submitLabel}
          </button>
        </div>
      </div>
    </form>
  );
}

function ColorPicker({ color, onChange }: { color: TeamColor; onChange: (c: TeamColor) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 block text-sm font-medium text-neutral-600 dark:text-neutral-400">
        팀 색깔
      </legend>
      <div className="flex flex-wrap gap-2">
        {TEAM_COLORS.map((c) => {
          const selected = c === color;
          return (
            <button
              key={c}
              type="button"
              onClick={() => onChange(c)}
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
      <p className="mt-1.5 text-xs text-neutral-500">이 팀의 모든 예약에 적용됩니다.</p>
    </fieldset>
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
  const me = useMe();
  const [result, formAction, pending] = useActionState<ActionState, FormData>(
    cancelReservationAction,
    null,
  );
  const [confirming, setConfirming] = useState(false);
  const [canceledBy, setCanceledBy] = useState(me.booker);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!result) return;
    if (result.ok) {
      inFlight.current = false;
      rememberBooker(canceledBy);
      onClose();
      return;
    }
    if (inFlight.current) {
      inFlight.current = false;
      // 취소가 거절됐다. 감춰둔 블록을 되살리고 시트를 다시 띄운다.
      onOptimisticFail(null, reservation.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const handleCancel = (fd: FormData) => {
    inFlight.current = true;
    onOptimistic(null, reservation.id);
    formAction(fd);
  };

  const starts = new Date(reservation.starts_at);
  const ends = new Date(reservation.ends_at);
  const started = starts.getTime() <= Date.now();
  const [sm, em] = minuteRange(starts, ends);
  const solo = isSolo(reservation.team_name);
  const mine = isMine(me, reservation);
  const who = solo ? soloOwner(reservation.team_name) : reservation.team_name;

  return (
    <div className="space-y-4">
      <Header
        title={
          <>
            {who}
            {solo ? <span className="ml-2 text-sm font-normal text-neutral-500">개인연습</span> : null}
            {mine ? (
              <span className="ml-2 rounded bg-neutral-900 px-1.5 py-0.5 align-middle text-[11px] font-medium text-white dark:bg-white dark:text-neutral-900">
                내 예약
              </span>
            ) : null}
          </>
        }
        sub={`${formatRangeKo(starts, ends)} · ${formatDuration(em - sm)}`}
      />

      {reservation.booked_by && !solo ? (
        <p className="text-sm">
          <span className="text-neutral-500">예약자</span>{" "}
          <span className="font-medium">{reservation.booked_by}</span>
        </p>
      ) : null}

      {reservation.memo ? (
        <p className="rounded-lg bg-neutral-100 px-3 py-2 text-sm dark:bg-neutral-800">
          {reservation.memo}
        </p>
      ) : null}

      {!mine && !started && (reservation.booked_by || solo) ? (
        <p className="text-xs text-neutral-500">
          이 시간이 꼭 필요하면 {reservation.booked_by ?? who}님께 먼저 연락해 조율해 주세요. 조율이
          끝나면 예약한 쪽이 시간을 줄이거나 옮기면 돼요.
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
            시간 바꾸기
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
            PIN 대신 확인 문구 + 취소하는 사람 이름. 누구 예약을 언제 지우는지 눈으로 확인하고,
            누가 지웠는지 기록이 남는다 (011 의 canceled_by).
          */}
          <p className="rounded-lg bg-red-50 px-3 py-2.5 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
            <strong>{who}</strong>의 {formatRangeKo(starts, ends)} 예약을 취소합니다.
          </p>
          <div>
            <Label htmlFor="canceledBy">취소하는 사람</Label>
            <input
              id="canceledBy"
              name="canceledBy"
              value={canceledBy}
              onChange={(e) => setCanceledBy(e.target.value)}
              maxLength={20}
              autoComplete="name"
              required
              className={inputClass}
              placeholder="내 이름"
            />
          </div>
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
              disabled={pending || !canceledBy.trim()}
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
