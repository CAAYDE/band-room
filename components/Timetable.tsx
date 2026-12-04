"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import BookingSheet, { type SheetState } from "@/components/BookingSheet";
import { blockClass } from "@/lib/colors";
import type { Reservation, Room, TeamInfo } from "@/lib/supabase";
import {
  HOURS,
  bookingOpensAt,
  formatHour,
  formatOpenKo,
  formatRangeKo,
  formatWeekLabel,
  minuteRange,
  shiftWeek,
  toKST,
  weekDays,
  weekKey,
  weekStart,
  weekdayKo,
  ymd,
} from "@/lib/time";
import {
  CLOSE_MIN,
  OPEN_MIN,
  SLOT,
  SLOT_STARTS,
  buildCells,
  formatMin,
  isFree,
  type Busy,
  type CellState,
} from "@/lib/slots";
import { isMine, isSolo, soloOwner, useMe } from "@/lib/me";

type Props = {
  weekStartIso: string;
  /** 서버가 알려준 현재 시각. 하이드레이션 불일치를 피하려고 초기값으로 쓰고, 시계 보정에도 쓴다. */
  serverNowIso: string;
  rooms: Room[];
  roomId: string;
  reservations: Reservation[];
  /** 앞으로 한 달 남짓의 예약 (모든 방). "내 다음 예약"용. */
  upcoming: Reservation[];
  teams: TeamInfo[];
  /** settings.max_duration_hours. */
  maxDurationHours: number;
};

/** 예약 한 건이 차지하는 칸 (분 단위). */
type Block = { reservation: Reservation; dayIndex: number; start: number; end: number };

/**
 * 30분 한 줄 높이 = 26px (버튼 24px + m-px 2px). 빈 칸을 30분마다 따로 누르게 되면서
 * 23px → 26px 로 늘렸다. 더 키우면 하루(15시간)가 한 화면에서 너무 길어진다.
 */
const ROW_PX = 26;
const ROW = `${ROW_PX / 16}rem`;
/** 브라우저 시계 보정 한도. 이보다 크게 어긋나면 페이지가 오래된 캐시라고 보고 무시한다. */
const MAX_SKEW_MS = 10 * 60_000;

const rowOf = (minute: number) => (minute - OPEN_MIN) / SLOT + 2;

/**
 * 블록 높이(30분 줄 수)에 들어가는 이름 줄 수. 한 줄 ≈ 12.5px, 30분 줄 = ROW_PX.
 * 개인연습은 아래에 "개인" 한 줄을 남긴다.
 */
function nameLines(span: number, solo: boolean): number {
  const lines = Math.floor((span * ROW_PX - 6) / 12.5);
  return Math.max(1, solo && span >= 2 ? lines - 1 : lines);
}

function clampLines(n: number): React.CSSProperties {
  // keep-all: "JPOP 연공" 은 띄어쓰기에서, 한글 단어는 통째로. 칸보다 긴 단어만 안에서 끊는다.
  return {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: n,
    overflow: "hidden",
    wordBreak: "keep-all",
    overflowWrap: "anywhere",
  };
}

/** 겹침 안내·배너에 쓰는 짧은 이름. 개인연습은 "이태운(개인)". */
const labelOf = (r: Reservation) =>
  isSolo(r.team_name) ? `${soloOwner(r.team_name)}(개인)` : r.team_name;

export default function Timetable({
  weekStartIso,
  serverNowIso,
  rooms,
  roomId,
  reservations,
  upcoming,
  teams,
  maxDurationHours,
}: Props) {
  const router = useRouter();
  const me = useMe();
  const [sheet, setSheet] = useState<SheetState>(null);
  // 주 이동은 서버 왕복이라 즉시 끝나지 않는다. isPending 으로 누른 즉시 반응을 준다.
  const [isPending, startTransition] = useTransition();

  /**
   * 낙관적 반영.
   *
   * 제출하면 서버 응답을 기다리지 않고 시간표를 먼저 바꾼다. 시트는 감추기만 하고
   * 언마운트하지 않는다 (BookingSheet 의 입력값과 useActionState 를 살려둬야
   * 실패했을 때 쓰던 내용 그대로 다시 보여줄 수 있다).
   *
   * draft  : 아직 서버에 없는 예약. 서버 데이터에 같은 것이 나타나면 걷어낸다.
   * hiding : 취소/이동으로 사라질 예약. 수정이면 그 자리를 대신하는 draft 의 id 를 함께 든다.
   */
  const [drafts, setDrafts] = useState<Reservation[]>([]);
  const [hiding, setHiding] = useState<{ id: string; draftId: string | null }[]>([]);
  // 서버 데이터가 도착한 시점의 최신 drafts 를 읽기 위한 참조.
  // 효과의 의존성에 drafts 를 넣으면 draft 를 얹자마자 정리가 돌아버린다.
  const draftsRef = useRef<Reservation[]>([]);
  useEffect(() => {
    draftsRef.current = drafts;
  }, [drafts]);
  const [sheetHidden, setSheetHidden] = useState(false);

  /**
   * 서버 데이터가 도착하면 이미 반영된 낙관적 항목을 정리한다.
   *
   * 시각은 문자열이 아니라 값으로 비교해야 한다. 우리가 만든 draft 는
   * toISOString() 이라 "...T04:00:00.000Z" 인데 Supabase 는 "...T04:00:00+00:00"
   * 을 돌려준다. 같은 순간인데 문자열은 다르다.
   */
  useEffect(() => {
    const at = (iso: string) => new Date(iso).getTime();
    const matched = new Set(
      draftsRef.current
        .filter((d) =>
          reservations.some(
            (r) =>
              r.room_id === d.room_id &&
              at(r.starts_at) === at(d.starts_at) &&
              r.team_name === d.team_name,
          ),
        )
        .map((d) => d.id),
    );
    setDrafts((prev) => prev.filter((d) => !matched.has(d.id)));
    // 취소는 id 가 사라지면 정리한다. 수정은 id 가 그대로 남은 채 시각만 바뀌므로
    // draft 가 서버 데이터와 짝지어졌을 때 함께 푼다.
    setHiding((prev) =>
      prev.filter(
        (h) =>
          reservations.some((r) => r.id === h.id) && !(h.draftId && matched.has(h.draftId)),
      ),
    );
  }, [reservations]);

  /** 화면에 그릴 예약 = 서버 데이터 − 사라질 것 + 아직 저장 중인 것. */
  const visible = useMemo<Reservation[]>(() => {
    const gone = new Set(hiding.map((h) => h.id));
    return [...reservations.filter((r) => !gone.has(r.id)), ...drafts];
  }, [reservations, hiding, drafts]);

  const draftIds = useMemo(() => new Set(drafts.map((d) => d.id)), [drafts]);

  const closeSheet = useCallback(() => {
    setSheet(null);
    setSheetHidden(false);
  }, []);

  /** 제출 직후. 시간표를 먼저 바꾸고 시트를 감춘다. */
  const onOptimistic = useCallback((draft: Reservation | null, removeId: string | null) => {
    if (draft) setDrafts((p) => [...p, draft]);
    if (removeId) setHiding((p) => [...p, { id: removeId, draftId: draft?.id ?? null }]);
    setSheetHidden(true);
  }, []);

  /** 서버가 거절했다. 낙관적 변경을 되돌리고 시트를 다시 보여준다. */
  const onOptimisticFail = useCallback((draftId: string | null, removeId: string | null) => {
    if (draftId) setDrafts((p) => p.filter((d) => d.id !== draftId));
    if (removeId) setHiding((p) => p.filter((h) => h.id !== removeId));
    setSheetHidden(false);
  }, []);

  /**
   * 서버 시계 보정. 17:00 오픈 카운트다운이 폰 시계에 끌려가면 안 된다.
   * 시간표를 새로 받을 때마다(30초, 오픈 직후 5초) 다시 맞춘다.
   */
  const [skewMs, setSkewMs] = useState(0);
  useEffect(() => {
    const skew = new Date(serverNowIso).getTime() - Date.now();
    setSkewMs(Math.abs(skew) <= MAX_SKEW_MS ? skew : 0);
  }, [serverNowIso]);

  // 과거 판정용 시각. 서버 값으로 시작해 마운트 후 30초마다 갱신한다.
  const [now, setNow] = useState(() => new Date(serverNowIso).getTime());
  useEffect(() => {
    setNow(Date.now() + skewMs);
    const id = setInterval(() => setNow(Date.now() + skewMs), 30_000);
    return () => clearInterval(id);
  }, [skewMs]);

  const start = useMemo(() => new Date(weekStartIso), [weekStartIso]);
  const days = useMemo(() => weekDays(start), [start]);
  const dayKeys = useMemo(() => days.map((d) => ymd(d)), [days]);

  const toBlock = useCallback(
    (r: Reservation): Block | null => {
      const dayIndex = dayKeys.indexOf(ymd(toKST(r.starts_at)));
      if (dayIndex < 0) return null;
      const [s, e] = minuteRange(r.starts_at, r.ends_at);
      return { reservation: r, dayIndex, start: s, end: Math.max(e, s + SLOT) };
    },
    [dayKeys],
  );

  const blocks = useMemo<Block[]>(
    () => visible.map(toBlock).filter((b): b is Block => b !== null),
    [visible, toBlock],
  );

  /** 날짜별로 화면에 보이는 예약 (낙관적 포함). 빈 칸 그리기에 쓴다. */
  const visibleBusy = useMemo(() => {
    const map = new Map<number, Busy[]>();
    for (const b of blocks) {
      const list = map.get(b.dayIndex) ?? [];
      list.push({ id: b.reservation.id, start: b.start, end: b.end, label: labelOf(b.reservation) });
      map.set(b.dayIndex, list);
    }
    return map;
  }, [blocks]);

  /**
   * 시트가 보는 "그날 이미 잡힌 시간". 서버 데이터만 쓴다.
   * 낙관적 draft 를 넣으면, 제출 직후 내 draft 가 내 선택과 "겹쳐" 보여서
   * 실패해 시트가 다시 떴을 때 엉뚱한 겹침 경고가 뜬다.
   */
  const sheetDate = sheet && sheet.mode !== "detail" ? sheet.date : null;
  const sheetExclude = sheet?.mode === "edit" ? sheet.reservation.id : null;
  const sheetBusy = useMemo<Busy[]>(() => {
    if (!sheetDate) return [];
    return reservations
      .filter((r) => r.id !== sheetExclude && ymd(toKST(r.starts_at)) === sheetDate)
      .map((r) => {
        const [s, e] = minuteRange(r.starts_at, r.ends_at);
        return { id: r.id, start: s, end: e, label: labelOf(r) };
      });
  }, [reservations, sheetDate, sheetExclude]);

  const hrefForWeek = useCallback(
    (weekStartDate: Date, room = roomId) => {
      const params = new URLSearchParams({ week: weekKey(weekStartDate) });
      if (rooms.length > 1) params.set("room", room);
      return `/?${params.toString()}`;
    },
    [rooms.length, roomId],
  );

  const goWeek = useCallback(
    (delta: number) => {
      startTransition(() => router.push(hrefForWeek(shiftWeek(start, delta))));
    },
    [router, hrefForWeek, start],
  );

  // 앞뒤 주를 미리 받아둔다. 실제로 누를 때 서버 왕복이 이미 끝나 있는 경우가 많다.
  useEffect(() => {
    router.prefetch(hrefForWeek(shiftWeek(start, -1)));
    router.prefetch(hrefForWeek(shiftWeek(start, 1)));
  }, [router, hrefForWeek, start]);

  const openCreate = (dayIndex: number, minute: number) =>
    setSheet({ mode: "create", date: dayKeys[dayIndex], start: minute });

  const openEdit = (reservation: Reservation) =>
    setSheet({ mode: "edit", reservation, date: ymd(toKST(reservation.starts_at)) });

  const todayKey = ymd(new Date(now));

  // 아직 열리지 않은 기간의 날짜. 칸은 눌러서 "미리 작성"할 수 있고, 예약하기 버튼도 누를 수 있다.
  // 열렸는지는 서버(DB now())가 판정한다. 열리기 전이면 NOT_OPEN_YET 으로 돌려보낸다.
  const closedDay = useMemo(
    () => dayKeys.map((k) => now < bookingOpensAt(k).getTime()),
    [dayKeys, now],
  );
  const firstClosed = closedDay.indexOf(true);
  const opensNote =
    firstClosed >= 0 ? formatOpenKo(bookingOpensAt(dayKeys[firstClosed])) : null;

  const cellsByDay = useMemo(
    () =>
      dayKeys.map((key, dayIndex) => {
        const busy = visibleBusy.get(dayIndex) ?? [];
        const dayStart = new Date(`${key}T00:00:00+09:00`).getTime();
        return buildCells((m): CellState => {
          if (!isFree(busy, m, m + SLOT)) return "busy";
          // 한국은 DST 가 없으므로 +09:00 고정 오프셋이 곧 KST 다.
          if (dayStart + m * 60_000 <= now) return "past";
          return closedDay[dayIndex] ? "closed" : "open";
        });
      }),
    [dayKeys, visibleBusy, now, closedDay],
  );

  // --- 내 다음 예약 ---------------------------------------------------------
  const myUpcoming = useMemo(
    () =>
      upcoming
        .filter((r) => isMine(me, r) && new Date(r.ends_at).getTime() > now)
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at)),
    [upcoming, me, now],
  );
  const nextMine = myUpcoming[0] ?? null;

  const showMine = (r: Reservation) => {
    const target = hrefForWeek(weekStart(r.starts_at), r.room_id);
    const inView =
      r.room_id === roomId && dayKeys.includes(ymd(toKST(r.starts_at)));
    if (inView) setSheet({ mode: "detail", reservation: r });
    else startTransition(() => router.push(target));
  };

  const sheetOpensAt =
    sheetDate !== null ? bookingOpensAt(sheetDate).getTime() : null;

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-2">
        <button
          onClick={() => goWeek(-1)}
          disabled={isPending}
          aria-label="이전 주"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-neutral-300 text-lg transition-colors active:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:active:bg-neutral-800"
        >
          ‹
        </button>
        <div className="text-center">
          <div className="flex items-center justify-center gap-1.5 font-semibold">
            {formatWeekLabel(start)}
            {/* 이동 중이라는 신호. 자리를 차지하지 않도록 폭을 고정한다. */}
            <span
              aria-hidden
              className={`h-3 w-3 rounded-full border-2 border-neutral-300 border-t-neutral-600 transition-opacity dark:border-neutral-700 dark:border-t-neutral-300 ${
                isPending ? "animate-spin opacity-100" : "opacity-0"
              }`}
            />
          </div>
          <button
            onClick={() => startTransition(() => router.push("/"))}
            disabled={isPending}
            className="text-xs text-neutral-500 underline-offset-2 hover:underline disabled:opacity-40"
          >
            이번 주로
          </button>
        </div>
        <button
          onClick={() => goWeek(1)}
          disabled={isPending}
          aria-label="다음 주"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-neutral-300 text-lg transition-colors active:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:active:bg-neutral-800"
        >
          ›
        </button>
      </div>

      {nextMine ? (
        <button
          onClick={() => showMine(nextMine)}
          className="mb-3 flex min-h-11 w-full items-center gap-2 rounded-lg border border-neutral-300 px-3 py-2 text-left text-sm dark:border-neutral-700"
        >
          <span className="shrink-0 rounded bg-neutral-900 px-1.5 py-0.5 text-[11px] font-medium text-white dark:bg-white dark:text-neutral-900">
            내 다음 예약
          </span>
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium tabular-nums">
              {formatRangeKo(new Date(nextMine.starts_at), new Date(nextMine.ends_at))}
            </span>{" "}
            <span className="text-neutral-600 dark:text-neutral-400">{labelOf(nextMine)}</span>
            {rooms.length > 1 ? (
              <span className="text-neutral-500">
                {" "}
                · {rooms.find((r) => r.id === nextMine.room_id)?.name}
              </span>
            ) : null}
          </span>
          {myUpcoming.length > 1 ? (
            <span className="shrink-0 text-xs text-neutral-500">외 {myUpcoming.length - 1}건</span>
          ) : null}
        </button>
      ) : null}

      {opensNote ? (
        <p className="mb-3 rounded-lg bg-neutral-100 px-3 py-2 text-center text-sm text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
          {firstClosed === 0 ? "이 주는" : `${dayKeys[firstClosed].slice(5).replace("-", "/")}부터는`}{" "}
          <strong>{opensNote}</strong>에 예약이 열립니다. 칸을 눌러 미리 작성해 둘 수 있어요.
        </p>
      ) : null}

      {rooms.length > 1 ? (
        <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
          {rooms.map((r) => (
            <button
              key={r.id}
              onClick={() => router.push(`/?week=${weekKey(start)}&room=${r.id}`)}
              className={`min-h-11 whitespace-nowrap rounded-lg px-4 text-sm font-medium ${
                r.id === roomId
                  ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
                  : "border border-neutral-300 dark:border-neutral-700"
              }`}
            >
              {r.name}
            </button>
          ))}
        </div>
      ) : null}

      {/*
        모바일에서는 7일이 화면 안에 다 들어가야 한다 (가로 스크롤 없음).
        360px 기준 (360 − 16 여백 − 2 테두리 − 32 시간축) ÷ 7 ≈ 44px.

        세로는 30분 = 1줄. 빈 칸은 1시간짜리(2줄 = 44px 버튼)를 기본으로 두고,
        30분만 비었을 때만 1줄짜리 칸이 생긴다. 그래서 30분 단위를 받으면서도
        평소의 터치 크기와 화면 높이는 예전(1시간 = 46px)과 같다.
      */}
      <div
        className={`overflow-x-auto overscroll-x-contain rounded-xl border border-neutral-200 transition-opacity dark:border-neutral-800 ${
          isPending ? "opacity-50" : ""
        }`}
      >
        <div
          className="grid min-w-0 grid-cols-[2rem_repeat(7,minmax(0,1fr))] sm:min-w-max sm:grid-cols-[3.25rem_repeat(7,minmax(6rem,1fr))]"
          style={{ gridTemplateRows: `2.25rem repeat(${SLOT_STARTS.length}, ${ROW})` }}
        >
          {/* 좌상단 빈 칸 — 시간 축과 같이 고정된다 */}
          <div className="sticky left-0 z-20 border-b border-r border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900" />

          {days.map((d, i) => {
            const isToday = dayKeys[i] === todayKey;
            return (
              <div
                key={dayKeys[i]}
                className={`flex flex-col items-center justify-center border-b border-neutral-200 text-[10px] leading-tight sm:text-xs dark:border-neutral-800 ${
                  isToday ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" : "bg-neutral-50 dark:bg-neutral-900"
                }`}
              >
                <span className="font-medium">{weekdayKo(d)}</span>
                {/* 좁은 화면에서는 "9/12" 가 안 들어가므로 일(日)만 남긴다. */}
                <span className={isToday ? "" : "text-neutral-500"}>
                  <span className="sm:hidden">{d.getDate()}</span>
                  <span className="hidden sm:inline">
                    {d.getMonth() + 1}/{d.getDate()}
                  </span>
                </span>
              </div>
            );
          })}

          {/* 시간 축 — 1시간마다 라벨, 그 아래 줄에 옅은 "30". 가로 스크롤에도 고정. */}
          {HOURS.map((h) => (
            <div
              key={`t-${h}`}
              className="sticky left-0 z-20 flex items-start justify-end border-r border-neutral-200 bg-neutral-50 pr-1 pt-0.5 text-[10px] tabular-nums text-neutral-500 sm:pr-1.5 sm:text-[11px] dark:border-neutral-800 dark:bg-neutral-900"
              style={{ gridColumn: 1, gridRow: `${rowOf(h * 60)} / span 2` }}
            >
              <span className="sm:hidden">{h}</span>
              <span className="hidden sm:inline">{formatHour(h)}</span>
              {/* 아래 줄(:30)의 맨 위에 맞춘다. 정시 라벨이 자기 줄 맨 위에 있는 것과 같은 규칙. */}
              <span
                aria-hidden
                className="absolute right-1 top-1/2 pt-0.5 text-[9px] leading-none text-neutral-400 sm:right-1.5 dark:text-neutral-600"
              >
                30
              </span>
            </div>
          ))}

          {/*
            빈 칸.
            open   : 점선 테두리 — 눌러서 예약
            closed : 아직 안 열린 날 — 눌러서 미리 작성 (옅은 배경, 테두리 없음)
            past   : 지난 시간 — 사선 줄무늬, 못 누름
          */}
          {cellsByDay.map((cells, dayIndex) =>
            cells.map((c) => (
              <button
                key={`s-${dayIndex}-${c.start}`}
                disabled={c.state === "past"}
                onClick={() => openCreate(dayIndex, c.start)}
                aria-label={`${dayKeys[dayIndex]} ${formatMin(c.start)} ${
                  c.state === "closed" ? "미리 작성" : "예약하기"
                }`}
                className={`m-px rounded-[3px] transition-colors ${
                  c.state === "closed"
                    ? "bg-neutral-100 active:bg-amber-50 dark:bg-neutral-900/60 dark:active:bg-amber-950/40"
                    : c.state === "past"
                      ? "cursor-default bg-[repeating-linear-gradient(135deg,transparent,transparent_3px,rgb(0_0_0/0.05)_3px,rgb(0_0_0/0.05)_6px)] dark:bg-[repeating-linear-gradient(135deg,transparent,transparent_3px,rgb(255_255_255/0.05)_3px,rgb(255_255_255/0.05)_6px)]"
                      : "border border-dashed border-neutral-300 bg-neutral-50 hover:border-solid hover:border-indigo-400 hover:bg-indigo-50 active:bg-indigo-100 dark:border-neutral-700 dark:bg-neutral-900/60 dark:hover:border-indigo-500 dark:hover:bg-indigo-950/50"
                }`}
                style={{ gridColumn: dayIndex + 2, gridRow: `${rowOf(c.start)} / span ${c.span}` }}
              />
            )),
          )}

          {/* 예약 블록 */}
          {blocks.map((b) => {
            const r = b.reservation;
            const past = new Date(r.ends_at).getTime() <= now;
            // 아직 서버에 저장되지 않은 낙관적 블록. 눌러도 열 상세가 없다.
            const saving = draftIds.has(r.id);
            const solo = isSolo(r.team_name);
            const mine = isMine(me, r);
            const span = (Math.min(b.end, CLOSE_MIN) - b.start) / SLOT;
            const tone = past
              ? "bg-neutral-200 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-500"
              : solo
                ? // 개인연습은 팀 색 대신 흰 바탕 + 점선. 팀 합주와 한눈에 구분된다.
                  "border border-dashed border-neutral-400 bg-white text-neutral-700 dark:border-neutral-500 dark:bg-neutral-950 dark:text-neutral-200"
                : blockClass(r.team_color);
            return (
              <button
                key={r.id}
                disabled={saving}
                onClick={() => setSheet({ mode: "detail", reservation: r })}
                aria-label={`${labelOf(r)} ${formatRangeKo(new Date(r.starts_at), new Date(r.ends_at))}${
                  mine ? " (내 예약)" : ""
                }`}
                className={`relative m-px flex flex-col items-stretch justify-start overflow-hidden rounded-[3px] px-1 py-0.5 text-left text-[10px] leading-tight sm:px-1.5 sm:py-1 sm:text-[11px] ${tone} ${
                  mine && !past
                    ? "ring-2 ring-neutral-900 ring-offset-1 dark:ring-white dark:ring-offset-neutral-950"
                    : ""
                } ${saving ? "animate-pulse opacity-60" : ""}`}
                style={{ gridColumn: b.dayIndex + 2, gridRow: `${rowOf(b.start)} / span ${span}` }}
              >
                {/*
                  모바일 칸 폭은 44px 남짓이라 "JPOP 연공"도 한 줄에 안 들어간다.
                  블록이 길면 그 높이만큼 줄을 바꿔 이름을 다 보여준다.
                */}
                <span className="block font-semibold" style={clampLines(nameLines(span, solo))}>
                  {solo ? soloOwner(r.team_name) : r.team_name}
                </span>
                {/* 30분짜리 블록은 한 줄뿐이라 이름만. 넓은 화면에서는 시간·메모를 더 보여준다. */}
                {span >= 2 ? (
                  <span className="block truncate opacity-70">
                    {solo ? "개인" : null}
                    <span className="hidden sm:inline">
                      {solo ? " · " : ""}
                      {formatMin(b.start)}–{formatMin(b.end)}
                    </span>
                  </span>
                ) : null}
                {span >= 3 && r.memo ? (
                  <span className="hidden truncate opacity-70 sm:block">{r.memo}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <p className="mt-3 text-center text-xs text-neutral-500">
        빈 칸을 눌러 예약하고, 예약 블록을 눌러 시간을 바꾸거나 취소하세요. 30분 단위로 잡을 수 있어요.
      </p>

      <BookingSheet
        state={sheet}
        roomId={roomId}
        maxDurationHours={maxDurationHours}
        busy={sheetBusy}
        teams={teams}
        skewMs={skewMs}
        opensAtMs={sheetOpensAt}
        hidden={sheetHidden}
        onClose={closeSheet}
        onEdit={openEdit}
        onOptimistic={onOptimistic}
        onOptimisticFail={onOptimisticFail}
      />
    </>
  );
}
