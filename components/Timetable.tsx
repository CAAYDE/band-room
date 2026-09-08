"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import BookingSheet, { type SheetState } from "@/components/BookingSheet";
import type { Reservation, Room } from "@/lib/supabase";
import {
  HOURS,
  formatHour,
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
};

/** 예약 한 건이 차지하는 슬롯을 (날짜, 시작시, 길이) 로 편다. */
type Block = { reservation: Reservation; dayIndex: number; startHour: number; span: number };

export default function Timetable({
  weekStartIso,
  serverNowIso,
  rooms,
  roomId,
  reservations,
}: Props) {
  const router = useRouter();
  const [sheet, setSheet] = useState<SheetState>(null);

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
    for (const r of reservations) {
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
  }, [reservations, dayKeys]);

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

  const goWeek = useCallback(
    (delta: number) => {
      const next = weekKey(shiftWeek(start, delta));
      const params = new URLSearchParams({ week: next });
      if (rooms.length > 1) params.set("room", roomId);
      router.push(`/?${params.toString()}`);
    },
    [start, router, rooms.length, roomId],
  );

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

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-2">
        <button
          onClick={() => goWeek(-1)}
          aria-label="이전 주"
          className="flex h-11 w-11 items-center justify-center rounded-lg border border-neutral-300 text-lg dark:border-neutral-700"
        >
          ‹
        </button>
        <div className="text-center">
          <div className="font-semibold">{formatWeekLabel(start)}</div>
          <button
            onClick={() => router.push("/")}
            className="text-xs text-neutral-500 underline-offset-2 hover:underline"
          >
            이번 주로
          </button>
        </div>
        <button
          onClick={() => goWeek(1)}
          aria-label="다음 주"
          className="flex h-11 w-11 items-center justify-center rounded-lg border border-neutral-300 text-lg dark:border-neutral-700"
        >
          ›
        </button>
      </div>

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

      {/* 가로 스크롤은 이 컨테이너 안에서만 일어난다. 페이지 전체는 가로로 스크롤되지 않는다. */}
      <div className="overflow-x-auto overscroll-x-contain rounded-xl border border-neutral-200 dark:border-neutral-800">
        <div
          className="grid min-w-max"
          style={{
            // 행 높이 46px − m-px 여백 2px = 버튼 44px. 터치 타겟 최소치를 버튼 자체가 만족해야 한다.
            gridTemplateColumns: "3.25rem repeat(7, minmax(6rem, 1fr))",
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
                className={`flex flex-col items-center justify-center border-b border-neutral-200 text-xs dark:border-neutral-800 ${
                  isToday ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" : "bg-neutral-50 dark:bg-neutral-900"
                }`}
              >
                <span className="font-medium">{weekdayKo(d)}</span>
                <span className={isToday ? "" : "text-neutral-500"}>
                  {d.getMonth() + 1}/{d.getDate()}
                </span>
              </div>
            );
          })}

          {/* 시간 축 — 가로 스크롤에도 고정 */}
          {HOURS.map((h, row) => (
            <div
              key={`t-${h}`}
              className="sticky left-0 z-20 flex items-start justify-end border-r border-neutral-200 bg-neutral-50 pr-1.5 pt-0.5 text-[11px] tabular-nums text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900"
              style={{ gridColumn: 1, gridRow: row + 2 }}
            >
              {formatHour(h)}
            </div>
          ))}

          {/* 빈 슬롯 */}
          {days.map((d, dayIndex) =>
            HOURS.map((h, row) => {
              if (occupied.get(dayIndex)?.has(h)) return null;
              // 한국은 DST 가 없으므로 +09:00 고정 오프셋이 곧 KST 다.
              const past =
                new Date(
                  `${dayKeys[dayIndex]}T${String(h).padStart(2, "0")}:00:00+09:00`,
                ).getTime() <= now;
              return (
                <button
                  key={`s-${dayIndex}-${h}`}
                  disabled={past}
                  onClick={() => openCreate(dayIndex, h)}
                  aria-label={`${dayKeys[dayIndex]} ${formatHour(h)} 예약하기`}
                  className={`m-px rounded transition-colors ${
                    past
                      ? "cursor-default bg-neutral-100 dark:bg-neutral-800/50"
                      : "hover:bg-neutral-100 active:bg-neutral-200 dark:hover:bg-neutral-800"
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
            return (
              <button
                key={b.reservation.id}
                onClick={() => setSheet({ mode: "detail", reservation: b.reservation })}
                className={`m-px overflow-hidden rounded px-1.5 py-1 text-left text-[11px] leading-tight ${
                  past
                    ? "bg-neutral-200 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-500"
                    : "bg-indigo-100 text-indigo-900 hover:bg-indigo-200 dark:bg-indigo-950 dark:text-indigo-100 dark:hover:bg-indigo-900"
                }`}
                style={{ gridColumn: b.dayIndex + 2, gridRow: `${row + 2} / span ${b.span}` }}
              >
                <span className="block truncate font-semibold">{b.reservation.team_name}</span>
                {b.reservation.memo ? (
                  <span className="block truncate opacity-70">{b.reservation.memo}</span>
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
        onClose={() => setSheet(null)}
        onEdit={openEdit}
      />
    </>
  );
}
