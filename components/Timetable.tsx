"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import BookingSheet, { type SheetState } from "@/components/BookingSheet";
import { blockClass } from "@/lib/colors";
import type { Reservation, Room } from "@/lib/supabase";
import {
  HOURS,
  bookingOpensAt,
  formatHour,
  formatOpenKo,
  formatWeekLabel,
  shiftWeek,
  toKST,
  weekDays,
  weekKey,
  weekdayKo,
  ymd,
} from "@/lib/time";

type Props = {
  weekStartIso: string;
  /** 서버가 알려준 현재 시각. 하이드레이션 불일치를 피하려고 초기값으로만 쓴다. */
  serverNowIso: string;
  rooms: Room[];
  roomId: string;
  reservations: Reservation[];
  /** settings.max_duration_hours. 종료 시각 선택지의 상한. */
  maxDurationHours: number;
};

/** 예약 한 건이 차지하는 슬롯을 (날짜, 시작시, 길이) 로 편다. */
type Block = { reservation: Reservation; dayIndex: number; startHour: number; span: number };

export default function Timetable({
  weekStartIso,
  serverNowIso,
  rooms,
  roomId,
  reservations,
  maxDurationHours,
}: Props) {
  const router = useRouter();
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
   * 을 돌려준다. 같은 순간인데 문자열은 다르다. 문자열로 비교하면 짝을 못 찾아
   * 서버 블록과 낙관적 블록이 같은 칸에 겹쳐 남는다.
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
    // id 로는 정리할 수 없다 — 대신 draft 가 서버 데이터와 짝지어졌을 때 함께 푼다.
    // (예전에는 id 가 남아 있다는 이유로 숨김이 풀리지 않아, 수정한 예약이
    //  새로고침하기 전까지 시간표에서 사라져 있었다.)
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

  // 과거 판정용 시각. 서버 값으로 시작해 마운트 후 1분마다 갱신한다.
  const [now, setNow] = useState(() => new Date(serverNowIso).getTime());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const start = useMemo(() => new Date(weekStartIso), [weekStartIso]);
  const days = useMemo(() => weekDays(start), [start]);
  const dayKeys = useMemo(() => days.map((d) => ymd(d)), [days]);

  const blocks = useMemo<Block[]>(() => {
    const out: Block[] = [];
    for (const r of visible) {
      const s = toKST(r.starts_at);
      const e = toKST(r.ends_at);
      const key = ymd(s);
      const dayIndex = dayKeys.indexOf(key);
      if (dayIndex < 0) continue;
      const startHour = s.getHours();
      const endHour = e.getHours() === 0 ? 24 : e.getHours();
      out.push({ reservation: r, dayIndex, startHour, span: Math.max(1, endHour - startHour) });
    }
    return out;
  }, [visible, dayKeys]);

  /** 날짜별로 이미 찬 시간. 빈 슬롯 렌더링과 종료 시각 선택지에 함께 쓴다. */
  const occupied = useMemo(() => {
    const map = new Map<number, Set<number>>();
    for (const b of blocks) {
      let set = map.get(b.dayIndex);
      if (!set) map.set(b.dayIndex, (set = new Set()));
      for (let h = b.startHour; h < b.startHour + b.span; h++) set.add(h);
    }
    return map;
  }, [blocks]);

  const hrefForWeek = useCallback(
    (delta: number) => {
      const params = new URLSearchParams({ week: weekKey(shiftWeek(start, delta)) });
      if (rooms.length > 1) params.set("room", roomId);
      return `/?${params.toString()}`;
    },
    [start, rooms.length, roomId],
  );

  const goWeek = useCallback(
    (delta: number) => {
      startTransition(() => router.push(hrefForWeek(delta)));
    },
    [router, hrefForWeek],
  );

  // 앞뒤 주를 미리 받아둔다. 실제로 누를 때 서버 왕복이 이미 끝나 있는 경우가 많다.
  useEffect(() => {
    router.prefetch(hrefForWeek(-1));
    router.prefetch(hrefForWeek(1));
  }, [router, hrefForWeek]);

  const openCreate = (dayIndex: number, hour: number) =>
    setSheet({
      mode: "create",
      date: dayKeys[dayIndex],
      hour,
      occupied: [...(occupied.get(dayIndex) ?? [])],
    });

  const openEdit = (reservation: Reservation) => {
    const s = toKST(reservation.starts_at);
    const dayIndex = dayKeys.indexOf(ymd(s));
    const taken = new Set(occupied.get(dayIndex) ?? []);
    // 자기 자신이 쓰고 있는 시간은 "빈 시간"으로 취급해야 이동 폭이 생긴다.
    const e = toKST(reservation.ends_at);
    const endHour = e.getHours() === 0 ? 24 : e.getHours();
    for (let h = s.getHours(); h < endHour; h++) taken.delete(h);
    setSheet({ mode: "edit", reservation, date: ymd(s), occupied: [...taken] });
  };

  const todayKey = ymd(new Date(now));

  // 아직 열리지 않은 기간의 날짜. 서버가 최종 판정하지만, 눌러 보고서야 거절당하지
  // 않도록 칸을 미리 막고 언제 열리는지 알려준다.
  const closedDay = useMemo(
    () => dayKeys.map((k) => now < bookingOpensAt(k).getTime()),
    [dayKeys, now],
  );
  const firstClosed = closedDay.indexOf(true);
  const opensNote =
    firstClosed >= 0 ? formatOpenKo(bookingOpensAt(dayKeys[firstClosed])) : null;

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

      {opensNote ? (
        <p className="mb-3 rounded-lg bg-neutral-100 px-3 py-2 text-center text-sm text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
          {firstClosed === 0 ? "이 주는" : `${dayKeys[firstClosed].slice(5).replace("-", "/")}부터는`}{" "}
          <strong>{opensNote}</strong>에 예약이 열립니다.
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
        그래서 좁은 화면에서는 시간축을 2rem 으로 줄이고 날짜 칸을 minmax(0,1fr) 로
        유동시킨다. 360px 기준 (360 − 16 여백 − 2 테두리 − 32 시간축) ÷ 7 ≈ 44px 로
        터치 타겟을 지키면서 한 주가 다 보인다.
        sm 이상에서만 예전처럼 최소 6rem 을 보장하고 넘치면 컨테이너 안에서 스크롤한다.
      */}
      <div
        className={`overflow-x-auto overscroll-x-contain rounded-xl border border-neutral-200 transition-opacity dark:border-neutral-800 ${
          isPending ? "opacity-50" : ""
        }`}
      >
        <div
          className="grid min-w-0 grid-cols-[2rem_repeat(7,minmax(0,1fr))] sm:min-w-max sm:grid-cols-[3.25rem_repeat(7,minmax(6rem,1fr))]"
          style={{
            // 행 높이 46px − m-px 여백 2px = 버튼 44px. 터치 타겟 최소치를 버튼 자체가 만족해야 한다.
            gridTemplateRows: `2.25rem repeat(${HOURS.length}, 2.875rem)`,
          }}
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

          {/* 시간 축 — 가로 스크롤에도 고정. 좁은 화면에서는 "9", 넓으면 "09:00". */}
          {HOURS.map((h, row) => (
            <div
              key={`t-${h}`}
              className="sticky left-0 z-20 flex items-start justify-end border-r border-neutral-200 bg-neutral-50 pr-1 pt-0.5 text-[10px] tabular-nums text-neutral-500 sm:pr-1.5 sm:text-[11px] dark:border-neutral-800 dark:bg-neutral-900"
              style={{ gridColumn: 1, gridRow: row + 2 }}
            >
              <span className="sm:hidden">{h}</span>
              <span className="hidden sm:inline">{formatHour(h)}</span>
            </div>
          ))}

          {/*
            빈 슬롯.
            예전에는 배경도 테두리도 없어서 "예약 가능"이 화면상 그냥 여백이었다.
            지난 시간에만 회색이 깔려 있어 오히려 못 쓰는 칸이 더 잘 보였다.
            이제 가능한 칸에 옅은 배경과 테두리를 줘서 누를 수 있는 칸으로 읽히게 하고,
            지난 시간은 사선 줄무늬로 확실히 구분한다. 모바일에는 hover 가 없으므로
            평상시 상태 자체가 신호를 담고 있어야 한다.
          */}
          {days.map((d, dayIndex) =>
            HOURS.map((h, row) => {
              if (occupied.get(dayIndex)?.has(h)) return null;
              // 한국은 DST 가 없으므로 +09:00 고정 오프셋이 곧 KST 다.
              const past =
                new Date(
                  `${dayKeys[dayIndex]}T${String(h).padStart(2, "0")}:00:00+09:00`,
                ).getTime() <= now;
              const closed = closedDay[dayIndex];
              return (
                <button
                  key={`s-${dayIndex}-${h}`}
                  disabled={past || closed}
                  onClick={() => openCreate(dayIndex, h)}
                  aria-label={`${dayKeys[dayIndex]} ${formatHour(h)} 예약하기`}
                  className={`m-px rounded-[3px] transition-colors ${
                    closed
                      ? "cursor-not-allowed bg-neutral-100/60 dark:bg-neutral-900/40"
                      : past
                      ? "cursor-default bg-[repeating-linear-gradient(135deg,transparent,transparent_3px,rgb(0_0_0/0.05)_3px,rgb(0_0_0/0.05)_6px)] dark:bg-[repeating-linear-gradient(135deg,transparent,transparent_3px,rgb(255_255_255/0.05)_3px,rgb(255_255_255/0.05)_6px)]"
                      : "border border-dashed border-neutral-300 bg-neutral-50 hover:border-solid hover:border-indigo-400 hover:bg-indigo-50 active:bg-indigo-100 dark:border-neutral-700 dark:bg-neutral-900/60 dark:hover:border-indigo-500 dark:hover:bg-indigo-950/50"
                  }`}
                  style={{ gridColumn: dayIndex + 2, gridRow: row + 2 }}
                />
              );
            }),
          )}

          {/* 예약 블록 */}
          {blocks.map((b) => {
            const row = HOURS.indexOf(b.startHour);
            if (row < 0) return null;
            const past = new Date(b.reservation.ends_at).getTime() <= now;
            // 아직 서버에 저장되지 않은 낙관적 블록. 눌러도 열 상세가 없다.
            const saving = draftIds.has(b.reservation.id);
            return (
              <button
                key={b.reservation.id}
                disabled={saving}
                onClick={() => setSheet({ mode: "detail", reservation: b.reservation })}
                // 팀이 고른 색으로 칠한다. 빈 칸이 점선이라 면 색만으로도 충분히 구분된다.
                className={`m-px overflow-hidden rounded-[3px] px-1 py-0.5 text-left text-[10px] leading-tight sm:px-1.5 sm:py-1 sm:text-[11px] ${
                  past
                    ? "bg-neutral-200 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-500"
                    : blockClass(b.reservation.team_color)
                } ${saving ? "animate-pulse opacity-60" : ""}`}
                style={{ gridColumn: b.dayIndex + 2, gridRow: `${row + 2} / span ${b.span}` }}
              >
                <span className="block truncate font-semibold">{b.reservation.team_name}</span>
                {/* 모바일 칸은 44px 남짓이라 메모까지 넣으면 팀 이름이 읽히지 않는다. */}
                {b.reservation.memo ? (
                  <span className="hidden truncate opacity-70 sm:block">
                    {b.reservation.memo}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <p className="mt-3 text-center text-xs text-neutral-500">
        빈 칸을 눌러 예약하고, 예약 블록을 눌러 수정하거나 취소하세요.
      </p>

      <BookingSheet
        state={sheet}
        roomId={roomId}
        maxDurationHours={maxDurationHours}
        hidden={sheetHidden}
        onClose={closeSheet}
        onEdit={openEdit}
        onOptimistic={onOptimistic}
        onOptimisticFail={onOptimisticFail}
      />
    </>
  );
}
