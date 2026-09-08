-- =============================================================
-- Task 2. 스키마
-- Supabase SQL Editor에 순서대로 실행한다 (001 → 002 → 003).
-- =============================================================

create extension if not exists btree_gist;
create extension if not exists pgcrypto with schema extensions;

-- -------------------------------------------------------------
-- rooms : 지금은 1개지만 스키마에 박아두지 않는다.
-- 방이 늘어나도 no_overlap 제약과 화면이 그대로 동작한다.
-- -------------------------------------------------------------
create table if not exists rooms (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  sort_order  int not null default 0,
  is_active   boolean not null default true
);

insert into rooms (name, sort_order)
values ('합주실', 0)
on conflict (name) do nothing;

-- -------------------------------------------------------------
-- teams : 팀 이름 + 4자리 PIN(bcrypt 해시)
-- -------------------------------------------------------------
create table if not exists teams (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  pin_hash    text not null,
  created_at  timestamptz not null default now()
);

-- -------------------------------------------------------------
-- settings : 단일 행. 운영 중 SQL 한 줄로 조정한다.
--   update settings set max_reservations_per_week = 3 where id = 1;
-- -------------------------------------------------------------
create table if not exists settings (
  id                        int primary key default 1,
  max_reservations_per_week int not null default 2,
  booking_opens_at          timestamptz,
  constraint settings_singleton check (id = 1)
);

insert into settings (id) values (1) on conflict (id) do nothing;

-- -------------------------------------------------------------
-- pin_attempts : PIN 무차별 대입 방어. 카운터는 오직 DB에만 존재한다.
-- -------------------------------------------------------------
create table if not exists pin_attempts (
  team_id       uuid primary key references teams(id) on delete cascade,
  fail_count    int not null default 0,
  locked_until  timestamptz
);

-- -------------------------------------------------------------
-- reservations : 이 프로젝트의 핵심 테이블
-- -------------------------------------------------------------
create table if not exists reservations (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references rooms(id),
  team_id     uuid not null references teams(id) on delete cascade,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  memo        text,
  created_at  timestamptz not null default now(),
  canceled_at timestamptz,

  constraint valid_range  check (ends_at > starts_at),
  constraint max_duration check (ends_at - starts_at <= interval '4 hours'),

  -- 그리드가 1시간 단위이므로 정시에만 시작/종료할 수 있다.
  -- 이 제약이 없으면 10:30 예약 한 건이 타임테이블 렌더링을 깨뜨린다.
  constraint slot_aligned check (
    date_trunc('hour', starts_at at time zone 'Asia/Seoul')
      = (starts_at at time zone 'Asia/Seoul')
    and
    date_trunc('hour', ends_at at time zone 'Asia/Seoul')
      = (ends_at at time zone 'Asia/Seoul')
  ),

  -- 운영 시간 09:00~24:00. 자정 넘김은 24:00 종료만 허용한다.
  constraint within_open_hours check (
    (starts_at at time zone 'Asia/Seoul')::time >= time '09:00'
    and (
      (ends_at at time zone 'Asia/Seoul')::time = time '00:00'
      or (ends_at at time zone 'Asia/Seoul')::time > time '09:00'
    )
    and (
      (ends_at at time zone 'Asia/Seoul')::date
        = (starts_at at time zone 'Asia/Seoul')::date
      or (ends_at at time zone 'Asia/Seoul')::time = time '00:00'
    )
  ),

  -- ★ 이 앱의 핵심. 같은 방 안에서 취소되지 않은 예약끼리는 절대 겹칠 수 없다.
  -- '[)' 를 명시한다: 12:00 종료와 12:00 시작은 겹치지 않는다.
  -- 애플리케이션에서 "빈 시간인지 조회 후 insert" 하면 16시 동시 접속에 race가 생긴다.
  -- 겹침 판정은 DB에게만 맡기고, 앱은 23P01(exclusion_violation)만 처리한다.
  constraint no_overlap exclude using gist (
    room_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  ) where (canceled_at is null)
);

create index if not exists reservations_room_starts_idx
  on reservations (room_id, starts_at) where canceled_at is null;

create index if not exists reservations_team_starts_idx
  on reservations (team_id, starts_at) where canceled_at is null;
