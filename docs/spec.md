# 합주실 예약 웹앱 구현 지시서 (rev.2)

> Claude Code에 그대로 붙여넣어 사용. 각 Task 완료 시 하단 검증 체크리스트를 통과해야 다음 Task로 진행.
>
> **rev.2 변경점**: pgcrypto/search_path 명시, `room_id` 도입, 슬롯 정시 정렬 강제,
> 팀당 예약 상한, `pin_attempts` upsert·RLS, keepalive 대상 수정, 실시간 갱신, service role key 제거.

## 0. 프로젝트 개요

동아리 합주실 예약을 밴드앱 댓글 수기 작성에서 웹 예약으로 전환한다.

**핵심 요구사항**
- 모바일 웹 / PC 웹 모두 정상 동작 (모바일이 주 사용처)
- 동시 사용자 최대 30명 수준, 특정 시각(예: 16:00)에 트래픽 스파이크
- 서버/DB 전부 무료 티어
- 예약 데이터 최소 1개월 이상 보존
- **시간 겹침 예약이 DB 레벨에서 원천 차단되어야 함** (이 프로젝트의 가장 중요한 요구사항)

**기술 스택 (확정)**
| 영역 | 선택 |
|---|---|
| 프레임워크 | Next.js 15 (App Router) + TypeScript |
| 스타일 | Tailwind CSS |
| DB | Supabase (Postgres, Free tier) |
| 호스팅 | Vercel (Hobby, 무료) |
| 인증 | 별도 로그인 없음. 팀 이름 + 4자리 PIN 방식 |
| 타임존 | 전 구간 `Asia/Seoul` 고정 |

**명시적 비목표 (의도적으로 하지 않는 것)**
- 팀 이름 선점 방지 / 이름 오타 병합 — 소규모 신뢰 집단이므로 사회적으로 해결한다.
- PIN 잠금의 팀 단위 방해(남의 팀을 일부러 잠그기) 대응 — 같은 이유로 다루지 않는다.
- PIN 분실 자동 복구 — 운영자가 Supabase 콘솔에서 직접 처리한다.

---

## Task 1. 프로젝트 초기 세팅

```bash
npx create-next-app@latest band-room --typescript --tailwind --app --eslint
cd band-room
npm i @supabase/supabase-js date-fns date-fns-tz
```

`.env.local`
```
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
```

> **service role key를 두지 않는다.** 모든 쓰기는 anon 키 + `security definer` RPC로만 이뤄지므로
> service role key가 필요한 경로가 존재하지 않는다. 두지 않는 것이 가장 확실한 유출 방지다.

### 검증 체크리스트
- [ ] `npm run dev` 실행 시 에러 없이 기동
- [ ] `.env.local`이 `.gitignore`에 포함되어 있음
- [ ] 저장소 전체에 `SERVICE_ROLE` 문자열이 존재하지 않음
- [ ] `npm run build` 통과

---

## Task 2. DB 스키마 (Supabase SQL Editor에서 실행)

```sql
create extension if not exists btree_gist;
create extension if not exists pgcrypto with schema extensions;

create table rooms (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  sort_order  int  not null default 0,
  is_active   boolean not null default true
);
insert into rooms (name, sort_order) values ('합주실', 0);

create table teams (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  pin_hash    text not null,
  created_at  timestamptz not null default now()
);

create table settings (
  id                        int primary key default 1,
  max_reservations_per_week int not null default 2,
  booking_opens_at          timestamptz,
  constraint settings_singleton check (id = 1)
);
insert into settings (id) values (1);

create table reservations (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references rooms(id),
  team_id     uuid not null references teams(id) on delete cascade,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  memo        text,
  created_at  timestamptz not null default now(),
  canceled_at timestamptz,

  constraint valid_range   check (ends_at > starts_at),
  constraint max_duration  check (ends_at - starts_at <= interval '4 hours'),

  -- 그리드가 1시간 단위이므로 정시에만 시작/종료할 수 있다.
  -- 이 제약이 없으면 10:30 예약 한 건이 타임테이블 렌더링을 깨뜨린다.
  constraint slot_aligned check (
    date_trunc('hour', starts_at at time zone 'Asia/Seoul') = (starts_at at time zone 'Asia/Seoul')
    and
    date_trunc('hour', ends_at   at time zone 'Asia/Seoul') = (ends_at   at time zone 'Asia/Seoul')
  ),

  -- 운영 시간 09:00~24:00 안에 있어야 하고, 자정을 넘길 수 없다.
  constraint within_open_hours check (
    (starts_at at time zone 'Asia/Seoul')::time >= time '09:00'
    and (
      (ends_at at time zone 'Asia/Seoul')::time = time '00:00'
      or (ends_at at time zone 'Asia/Seoul')::time > time '09:00'
    )
    and (
      (ends_at at time zone 'Asia/Seoul')::date = (starts_at at time zone 'Asia/Seoul')::date
      or (ends_at at time zone 'Asia/Seoul')::time = time '00:00'
    )
  ),

  -- 같은 방 안에서, 취소되지 않은 예약끼리는 시간대가 절대 겹칠 수 없음.
  -- '[)' 를 명시한다: 12:00 종료와 12:00 시작은 겹치지 않는다.
  constraint no_overlap exclude using gist (
    room_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  ) where (canceled_at is null)
);

create index reservations_room_starts_idx
  on reservations (room_id, starts_at) where canceled_at is null;
create index reservations_team_starts_idx
  on reservations (team_id, starts_at) where canceled_at is null;
```

> `no_overlap` 제약이 이 앱의 핵심이다. 애플리케이션 레벨에서 "빈 시간인지 조회 후 insert" 하는 방식은
> 16시 동시 접속 상황에서 반드시 race condition이 발생한다. 겹침 판정은 **DB에게만** 맡기고,
> 앱은 `23P01` (exclusion_violation) 에러 코드를 잡아 사용자에게 안내한다.
>
> `room_id with =` 를 섞기 때문에 `btree_gist`가 실제로 필요하다.
> (단일 range 컬럼만 쓸 때는 불필요한 확장이었다.)

### 검증 체크리스트
- [ ] 겹치는 두 예약을 연속 insert 하면 두 번째가 `23P01` 에러로 실패
- [ ] **서로 다른 방**의 같은 시간대 예약 2건은 모두 성공
- [ ] 10:00~12:00 예약 후 12:00~14:00 insert가 성공 (경계는 겹침이 아님)
- [ ] 첫 예약을 `canceled_at = now()`로 업데이트한 뒤 같은 시간대 insert가 성공
- [ ] `ends_at <= starts_at`인 행 insert가 `valid_range`로 거부됨
- [ ] 5시간짜리 예약 insert가 `max_duration`으로 거부됨
- [ ] 10:30 시작 예약이 `slot_aligned`로 거부됨
- [ ] 08:00 시작 예약이 `within_open_hours`로 거부됨
- [ ] 23:00~24:00 예약은 성공하고, 23:00~다음날 01:00은 거부됨

---

## Task 3. RLS 및 RPC

```sql
alter table teams         enable row level security;
alter table reservations  enable row level security;
alter table rooms         enable row level security;
alter table settings      enable row level security;
alter table pin_attempts  enable row level security;   -- Task 3.2에서 생성

-- 조회는 누구나 가능
create policy "read reservations" on reservations for select using (true);
create policy "read teams"        on teams        for select using (true);
create policy "read rooms"        on rooms        for select using (true);
create policy "read settings"     on settings     for select using (true);

-- pin_attempts 에는 select 정책을 만들지 않는다.
-- RLS만 켜고 정책이 없으면 anon 은 아무것도 읽지 못하며,
-- security definer RPC 는 정책을 우회하므로 정상 동작한다.
-- 쓰기는 어떤 테이블에도 정책으로 열지 않는다. 아래 RPC로만 처리.
```

**모든 RPC의 공통 시그니처 규칙 — 반드시 지킬 것**

```sql
create or replace function ...(...)
returns ...
language plpgsql
security definer
set search_path = public, extensions   -- ★ 필수
as $$ ... $$;
```

> Supabase는 `pgcrypto`를 `extensions` 스키마에 설치한다. `security definer` 함수는 search_path가
> 고정되지 않으면 `crypt()` / `gen_salt()` 를 찾지 못해 런타임에 실패한다.
> 동시에 search_path 미고정은 Supabase security linter의 경고 대상이기도 하다.

**실행 권한을 명시한다** (함수는 기본적으로 `PUBLIC`에 EXECUTE가 열린다):

```sql
revoke execute on function create_reservation(text,text,uuid,timestamptz,timestamptz,text) from public;
grant  execute on function create_reservation(text,text,uuid,timestamptz,timestamptz,text) to anon, authenticated;
-- cancel_reservation / update_reservation 도 동일하게 처리
```

RPC 두 개를 작성한다.

1. `create_reservation(p_team_name text, p_pin text, p_room_id uuid, p_starts_at timestamptz, p_ends_at timestamptz, p_memo text)`
   - 팀 이름을 `trim` 후 조회. 팀이 없으면 신규 생성(PIN 저장), 있으면 PIN 검증 후 진행
   - PIN 불일치 시 `raise exception 'INVALID_PIN'`
   - 주당 예약 상한 검사 (Task 3.3)
   - insert 시 exclusion violation은 그대로 전파
2. `cancel_reservation(p_reservation_id uuid, p_pin text)`
   - 해당 예약 소유 팀의 PIN 검증 후 `canceled_at = now()`
   - 이미 시작된 예약은 취소 불가 (`raise exception 'ALREADY_STARTED'`)

PIN은 `pgcrypto`의 `crypt()` / `gen_salt('bf')`로 해시 저장. 평문 저장 금지.

### 검증 체크리스트
- [ ] anon 키로 `reservations` 테이블에 직접 insert 시도 → RLS로 거부됨
- [ ] anon 키로 select → 정상 조회됨
- [ ] anon 키로 `pin_attempts` select → 0행 (정책 없음)
- [ ] 잘못된 PIN으로 `create_reservation` 호출 → `INVALID_PIN`
- [ ] 신규 팀 이름으로 호출 → 팀 자동 생성 + 예약 성공
- [ ] `teams.pin_hash`에 평문 PIN이 저장되어 있지 않음
- [ ] 과거 예약에 `cancel_reservation` 호출 → `ALREADY_STARTED`
- [ ] Supabase Dashboard의 Security Advisor에 search_path 경고가 없음

---

## Task 3.1. 예약 수정(Update) RPC

`update_reservation(p_reservation_id uuid, p_pin text, p_starts_at timestamptz, p_ends_at timestamptz, p_memo text)`

- 소유 팀의 PIN 검증 후 `starts_at` / `ends_at` / `memo` 갱신
- 이미 시작된 예약은 수정 불가 (`raise exception 'ALREADY_STARTED'`)
- 취소된 예약(`canceled_at is not null`)은 수정 불가 (`raise exception 'ALREADY_CANCELED'`)
- 겹침 검사는 **직접 구현하지 말 것**. Task 2의 EXCLUDE 제약이 UPDATE에도 그대로 적용되며 자기 자신은 비교 대상에서 제외된다. 충돌 시 `23P01`이 그대로 올라오므로 Task 5의 에러 핸들링을 재사용한다.
- `valid_range` / `max_duration` / `slot_aligned` / `within_open_hours` 체크 제약도 UPDATE에 자동 적용된다.
- 주당 상한은 **재검사하지 않는다** (건수가 늘지 않는 수정이므로).

### 검증 체크리스트
- [ ] 자기 자신의 시간을 그대로 두고 메모만 수정 → `23P01` 없이 성공 (자기 충돌이 나지 않는지 확인)
- [ ] 다른 팀 예약과 겹치는 시간으로 이동 → `23P01`로 거부
- [ ] 겹치지 않는 빈 시간으로 이동 → 성공
- [ ] 잘못된 PIN → `INVALID_PIN`
- [ ] 이미 시작된 예약 수정 시도 → `ALREADY_STARTED`
- [ ] 취소된 예약 수정 시도 → `ALREADY_CANCELED`
- [ ] 5시간으로 늘리는 수정 → `max_duration`으로 거부

---

## Task 3.2. PIN 시도 제한

4자리 PIN은 조합이 1만 개뿐이라 anon 키로 RPC를 반복 호출하면 뚫린다. 팀 단위 잠금을 건다.

```sql
create table pin_attempts (
  team_id       uuid primary key references teams(id) on delete cascade,
  fail_count    int not null default 0,
  locked_until  timestamptz
);
```

PIN을 검증하는 모든 RPC(`create_reservation`, `cancel_reservation`, `update_reservation`)가 공통 헬퍼
`verify_team_pin(p_team_id uuid, p_pin text)` 를 거치게 한다.

- 검증 **진입 시**: `locked_until > now()`이면 즉시 `raise exception 'LOCKED:%', 남은초` (남은 초를 메시지에 포함)
- 실패 시: `fail_count + 1`. 5회 도달하면 `locked_until = now() + interval '10 minutes'`, `fail_count = 0`
- 성공 시: `fail_count = 0`, `locked_until = null`
- 신규 팀 생성 경로에는 적용하지 않는다 (검증할 기존 PIN이 없음)

> **행 생성은 반드시 upsert로 한다.** `pin_attempts`에 행이 없는 팀에 대해 `update`만 하면
> 0행이 갱신되어 잠금이 조용히 무력화된다.
> ```sql
> insert into pin_attempts (team_id, fail_count)
> values (p_team_id, 1)
> on conflict (team_id) do update set fail_count = pin_attempts.fail_count + 1
> returning fail_count into v_fail;
> ```

프론트에서는 `LOCKED`를 "PIN을 여러 번 틀렸습니다. N분 후 다시 시도해주세요."로 매핑한다.

### 검증 체크리스트
- [ ] 틀린 PIN 5회 연속 → 6회째에 `LOCKED`
- [ ] **`pin_attempts`에 행이 없던 팀**도 첫 실패부터 카운트가 정상 증가함
- [ ] 잠금 상태에서 **올바른** PIN을 넣어도 `LOCKED` (잠금이 우선)
- [ ] `locked_until` 경과 후 올바른 PIN → 정상 통과
- [ ] 중간에 성공하면 `fail_count`가 0으로 초기화됨 (4회 실패 → 성공 → 4회 실패 시 잠기지 않음)
- [ ] A팀 잠금이 B팀 예약에 영향을 주지 않음
- [ ] 잠금 카운트가 클라이언트가 아닌 DB에만 존재함

---

## Task 3.3. 팀당 주간 예약 상한

겹침만 막으면 한 팀이 4시간짜리를 연달아 잡아 주중을 독식할 수 있다.
`settings.max_reservations_per_week` (기본 2) 로 제한한다. 운영 중 조정은 SQL 한 줄:

```sql
update settings set max_reservations_per_week = 3 where id = 1;
```

`create_reservation` 안에서만 검사한다.

- 주 경계는 **Asia/Seoul 기준 월요일 00:00 ~ 다음 월요일 00:00**
- 대상은 `p_starts_at`이 속한 주의, 해당 팀의 `canceled_at is null` 예약 건수
- 상한 도달 시 `raise exception 'WEEK_LIMIT:%', v_max`

> **동시성 주의**: 건수 집계 후 insert 하는 구조라 그 자체로 race가 있다.
> 집계 직전에 팀 행을 잠가 직렬화한다:
> ```sql
> perform 1 from teams where id = v_team_id for update;
> ```
> EXCLUDE 제약과 달리 이건 DB가 대신 해주지 않으므로 반드시 명시적으로 잠가야 한다.
> 잠금 범위가 팀 단위이므로 서로 다른 팀의 동시 예약은 직렬화되지 않는다.

### 검증 체크리스트
- [ ] 같은 주에 3번째 예약 시도 → `WEEK_LIMIT`
- [ ] 그중 1건을 취소한 뒤 재시도 → 성공
- [ ] 다음 주 예약은 같은 주 상한과 무관하게 성공
- [ ] 일요일 23:00 예약과 다음 월요일 09:00 예약이 서로 다른 주로 계산됨
- [ ] 두 브라우저에서 동시에 3번째/4번째 예약 제출 → 정확히 하나만 성공
- [ ] `update settings set max_reservations_per_week = 3` 후 3건째가 성공

---

## Task 4. 화면 — 주간 타임테이블 (`/`)

- 세로축 09:00~24:00 (1시간 단위), 가로축 월~일 7일
- 예약된 블록에 팀 이름 표시, 빈 칸은 탭 가능
- 좌우 스와이프/버튼으로 주 이동, 기본은 이번 주
- 방이 2개 이상이면 상단에 방 선택 탭을 노출한다. 1개면 탭을 숨긴다.
- **모바일**: 가로 스크롤 컨테이너, 시간 축은 `sticky left-0`. 터치 타겟 최소 44px
- **PC**: `max-w-5xl` 중앙 정렬, 7일 전체가 스크롤 없이 보임
- 데이터는 서버 컴포넌트에서 해당 주 범위만 조회하며, **반드시 `canceled_at is null` 로 필터한다**

**타임존 — 전 구간 Asia/Seoul 고정**
> Vercel 서버는 UTC로 동작한다. "이번 주"의 경계도, "지난 시간대" 판정도 서버 로컬 시각으로 계산하면
> 한국 시각과 어긋난다. 주 경계 계산과 과거 판정은 전부 `date-fns-tz`의
> `TZDate` / `toZonedTime` 으로 `Asia/Seoul` 기준으로 수행한다. `new Date()` 의 로컬 메서드
> (`getHours()`, `getDay()` 등)를 날짜 계산에 직접 쓰지 않는다.

**다른 사용자의 예약 반영**
> `revalidatePath('/')` 는 제출한 본인 화면만 갱신한다. 16시 스파이크에는 남이 방금 잡은 슬롯을
> 모른 채 계속 탭하게 된다. Supabase Realtime으로 `reservations` 테이블 변경을 구독해
> 변경 감지 시 `router.refresh()` 를 호출한다. (Realtime은 대상 테이블에 대해
> `alter publication supabase_realtime add table reservations;` 가 필요하다.)
> 구독이 끊긴 경우를 대비해 60초 폴링을 폴백으로 둔다.

### 검증 체크리스트
- [ ] 375px 뷰포트에서 가로 오버플로우로 인한 페이지 전체 스크롤이 없음
- [ ] 시간 축이 가로 스크롤 시 고정됨
- [ ] 1280px 뷰포트에서 7일이 한 화면에 표시됨
- [ ] 지난 시간대는 회색 처리되고 탭해도 반응 없음
- [ ] 취소된 예약이 타임테이블에 남아있지 않음
- [ ] 예약 0건인 주에도 레이아웃이 깨지지 않음
- [ ] 서버 TZ를 UTC로 두고 실행해도 주 경계·과거 판정이 한국 시각 기준으로 맞음
- [ ] 브라우저 A에서 예약 생성 시 브라우저 B가 새로고침 없이 갱신됨

---

## Task 5. 예약 생성 / 취소 플로우

- 빈 슬롯 탭 → 바텀시트(모바일) / 모달(PC) 오픈
- 입력: 팀 이름, 시작~종료 시간, PIN 4자리, 메모(선택)
- Server Action에서 RPC 호출, 에러 코드별 한국어 메시지 매핑
  - `23P01` → "방금 다른 팀이 예약했어요. 시간표를 새로고침했습니다."
  - `INVALID_PIN` → "PIN이 일치하지 않습니다."
  - `LOCKED` → "PIN을 여러 번 틀렸습니다. N분 후 다시 시도해주세요."
  - `WEEK_LIMIT` → "이번 주 예약 가능 횟수(N회)를 모두 사용했습니다."
  - `ALREADY_STARTED` → "이미 시작된 예약은 변경할 수 없습니다."
  - `ALREADY_CANCELED` → "이미 취소된 예약입니다."
- 성공 시 `revalidatePath('/')`
- **`23P01` 발생 시에도 `revalidatePath('/')` 를 호출한다.** 사용자에게 "새로고침해주세요"라고
  요구하지 말고 앱이 알아서 최신 상태를 보여준 뒤 다시 고르게 한다.
- 예약 블록 탭 → 상세 + 수정 / 취소 버튼 (각각 PIN 입력)
- 수정 폼은 생성 폼과 같은 컴포넌트를 재사용하고 기존 값을 프리필한다
- 팀 이름은 `localStorage`에 기억해 다음 예약 시 자동 입력 (PIN은 절대 저장하지 않는다)

### 검증 체크리스트
- [ ] 제출 중 버튼이 disabled 되어 더블 탭 중복 제출이 불가능
- [ ] 겹침 에러 발생 시 폼이 닫히지 않고 입력값이 유지되며, 뒤 시간표는 최신으로 갱신됨
- [ ] 성공 후 새로고침 없이 타임테이블에 즉시 반영
- [ ] 모바일에서 키보드가 올라와도 제출 버튼이 가려지지 않음
- [ ] PIN 입력 필드가 `inputMode="numeric"` + `maxLength={4}`
- [ ] `localStorage`에 PIN이 저장되지 않음
- [ ] 두 브라우저에서 같은 슬롯을 동시에 제출 → 정확히 하나만 성공
- [ ] 수정 폼 진입 시 기존 시간/메모가 프리필됨
- [ ] 수정 충돌(`23P01`) 시에도 생성과 동일한 안내 문구가 나옴

---

## Task 6. 배포 및 무료 티어 운영

- GitHub 저장소 → Vercel 임포트, 환경변수 2개 등록 (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`)
- **주의**: Supabase 무료 프로젝트는 7일간 요청이 없으면 자동 일시정지된다. 데이터가 삭제되진 않지만 앱이 죽는다.
  - GitHub Actions로 3일마다 ping 하는 워크플로 추가
  - **ping 대상은 반드시 DB를 실제로 건드리는 엔드포인트여야 한다.** `/` 는 캐시/CDN에서
    응답할 수 있어 Supabase까지 요청이 도달하지 않는다. `/api/health` 를 만들어
    `export const dynamic = 'force-dynamic'` 을 걸고 그 안에서 실제 쿼리를 수행한 뒤
    행 수를 응답에 포함시킨다. 워크플로는 응답 본문까지 검증한다.
  - GitHub Actions의 `schedule` 크론은 저장소가 60일간 무활동이면 자동 비활성화된다.
    `workflow_dispatch` 도 함께 열어두고, 비활성화 알림 메일을 무시하지 않는다.
- 1개월 보존 요구사항은 무료 티어 500MB 한도에서 수년치가 들어가므로 별도 조치 불필요. 삭제 배치를 만들지 말 것.

### 검증 체크리스트
- [ ] 배포된 URL을 실제 휴대폰에서 열어 예약 생성까지 성공
- [ ] Vercel 빌드 로그에 환경변수 누락 경고 없음
- [ ] keepalive 워크플로가 수동 실행으로 200 응답 확인
- [ ] `/api/health` 응답이 캐시되지 않고 매번 DB에서 오는지 확인 (행 수 변화가 즉시 반영)
- [ ] 브라우저 개발자도구 Network 탭에 anon 키 외의 키가 노출되지 않음

---

## Task 7. (선택) 오픈 시각 제어

기존처럼 "16시에 오픈" 방식을 유지하려면 `settings.booking_opens_at` (Task 2에서 이미 추가됨)을 사용한다.

- `create_reservation` 진입부에서 `booking_opens_at is not null and now() < booking_opens_at` 이면
  `raise exception 'NOT_OPEN_YET:%', 남은초`
- 프론트에 카운트다운 표시
- 오픈 순간 30명이 같은 슬롯에 몰리면 대부분 `23P01`을 받는다.
  Task 5의 "충돌 시 자동 revalidate"와 Task 4의 Realtime 갱신이 여기서 필수적으로 동작해야 한다.

### 검증 체크리스트
- [ ] 오픈 전 예약 시도 → 거부 + 남은 시간 안내
- [ ] 오픈 시각 통과 후 정상 예약
- [ ] 클라이언트 시계를 조작해도 서버가 거부함
- [ ] 오픈 직후 동시 제출 시 실패한 쪽 화면이 자동으로 최신 시간표를 보여줌
