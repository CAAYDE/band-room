import { HOURS } from "@/lib/time";

/**
 * 첫 진입과 새로고침에서 서버가 Supabase 를 읽는 동안 보여줄 뼈대.
 *
 * 주 이동은 useTransition 으로 이전 화면을 유지하므로 여기까지 오지 않는다.
 * 이 화면이 필요한 건 캐시가 없는 첫 로드다. 빈 화면 대신 시간표 모양을 먼저 그려
 * 레이아웃이 나중에 밀리지 않게 한다.
 */
export default function Loading() {
  return (
    <main className="mx-auto max-w-5xl px-2 py-5 sm:px-4">
      <header className="mb-4">
        <h1 className="text-xl font-bold">합주실 예약</h1>
      </header>

      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="h-11 w-11 rounded-lg border border-neutral-300 dark:border-neutral-700" />
        <div className="h-5 w-40 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800" />
        <div className="h-11 w-11 rounded-lg border border-neutral-300 dark:border-neutral-700" />
      </div>

      <div className="overflow-hidden rounded-xl border border-neutral-200 dark:border-neutral-800">
        <div
          className="grid min-w-0 grid-cols-[2rem_repeat(7,minmax(0,1fr))] sm:grid-cols-[3.25rem_repeat(7,minmax(6rem,1fr))]"
          style={{ gridTemplateRows: `2.25rem repeat(${HOURS.length}, 2.875rem)` }}
        >
          <div className="border-b border-r border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900" />
          {Array.from({ length: 7 }, (_, i) => (
            <div
              key={`h-${i}`}
              className="border-b border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900"
            />
          ))}
          {HOURS.map((h, row) => (
            <div
              key={`t-${h}`}
              className="border-r border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900"
              style={{ gridColumn: 1, gridRow: row + 2 }}
            />
          ))}
          {Array.from({ length: 7 }, (_, day) =>
            HOURS.map((h, row) => (
              <div
                key={`s-${day}-${h}`}
                className="m-px animate-pulse rounded-[3px] bg-neutral-100 dark:bg-neutral-900"
                style={{ gridColumn: day + 2, gridRow: row + 2 }}
              />
            )),
          )}
        </div>
      </div>
    </main>
  );
}
