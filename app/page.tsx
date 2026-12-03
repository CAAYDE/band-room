import Timetable from "@/components/Timetable";
import LiveRefresher from "@/components/LiveRefresher";
import { loadWeek } from "@/lib/data";
import { isGateEnabled } from "@/lib/gate";
import { nowKST, parseWeekKey, toUtcIso, weekStart } from "@/lib/time";

// 예약 화면은 항상 최신이어야 한다. 정적 캐시에 올리지 않는다.
export const dynamic = "force-dynamic";

type SearchParams = Promise<{ week?: string; room?: string }>;

export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const { week, room } = await searchParams;
  const anchor = parseWeekKey(week) ?? weekStart(nowKST());
  const data = await loadWeek(anchor, room);

  return (
    // 좁은 화면에서는 좌우 여백을 줄여야 시간표 7일이 다 들어간다.
    <main className="mx-auto max-w-5xl px-2 py-5 sm:px-4">
      <header className="mb-4">
        <h1 className="text-xl font-bold">합주실 예약</h1>
      </header>

      {/*
        게이트가 꺼져 있으면 앱은 멀쩡히 돌지만 아무나 들어올 수 있다.
        환경변수를 깜빡했다고 앱을 멈추는 대신, 눈에 띄게 알린다.
      */}
      {!isGateEnabled() ? (
        <p className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <strong>사이트 비밀번호가 설정되지 않았습니다.</strong> 지금은 주소를 아는 누구나
          들어올 수 있습니다. Vercel → Settings → Environment Variables 에{" "}
          <code>SITE_PASSWORD</code> 를 추가하세요.
        </p>
      ) : null}

      {!data.configured ? (
        <SetupNotice />
      ) : (
        <>
          {data.error ? (
            <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
              {data.error}
            </p>
          ) : null}

          {data.rooms.length === 0 ? (
            <p className="rounded-lg border border-neutral-200 p-4 text-sm text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
              등록된 합주실이 없습니다. <code>rooms</code> 테이블에 한 건 이상 넣어주세요.
            </p>
          ) : (
            <Timetable
              weekStartIso={toUtcIso(weekStart(anchor))}
              serverNowIso={new Date().toISOString()}
              rooms={data.rooms}
              roomId={data.roomId}
              reservations={data.reservations}
              upcoming={data.upcoming}
              teams={data.teams}
              maxDurationHours={data.settings.max_duration_hours}
            />
          )}

          {/* 주간 상한이 null 이면 무제한이므로 안내할 것이 없다. */}
          {data.settings.max_reservations_per_week !== null ? (
            <p className="mt-6 text-center text-xs text-neutral-500">
              한 팀당 주 {data.settings.max_reservations_per_week}회까지 예약할 수 있습니다.
            </p>
          ) : null}

          <LiveRefresher />
        </>
      )}
    </main>
  );
}

function SetupNotice() {
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-800 dark:bg-amber-950">
      <p className="font-semibold">Supabase 연결이 아직 설정되지 않았습니다.</p>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-neutral-700 dark:text-neutral-300">
        <li>
          Supabase 프로젝트를 만들고 SQL Editor 에서 <code>supabase/migrations/</code> 의 001 → 002
          → 003 을 순서대로 실행합니다.
        </li>
        <li>
          프로젝트 루트에 <code>.env.local</code> 을 만들고 아래 두 값을 채웁니다.
        </li>
      </ol>
      <pre className="mt-2 overflow-x-auto rounded-lg bg-white p-3 text-xs dark:bg-neutral-900">
        {`SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SECRET_KEY=sb_secret_...`}
      </pre>
      <p className="mt-2 text-neutral-700 dark:text-neutral-300">
        키는 서버에서만 쓰이고 브라우저로 내려가지 않습니다. 자세한 내용은 README 를 참고하세요.
      </p>
    </div>
  );
}
