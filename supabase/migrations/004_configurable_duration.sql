-- -------------------------------------------------------------
-- 004 — 합주 최대 길이를 settings 로 옮긴다.
--
-- 기존에는 reservations 의 CHECK 제약이 4시간을 하드코딩하고 있었다.
-- CHECK 는 다른 테이블을 참조할 수 없으므로(서브쿼리 금지) 값을 운영 중에
-- 바꾸려면 매번 마이그레이션이 필요했다.
--
-- 그래서 두 층으로 나눈다.
--   1) settings.max_duration_hours  — 실제 운영값. RPC 가 읽어서 강제한다.
--   2) max_duration_ceiling 제약     — DB 최후 방어선. RPC 를 우회한 직접 INSERT 도 막는다.
--
-- 상한을 12시간으로 넓히지만 운영값 기본은 그대로 4시간이라 동작은 변하지 않는다.
-- 기존 예약은 모두 4시간 이하이므로 제약 교체는 무검증으로 통과한다.
-- -------------------------------------------------------------

alter table settings
  add column if not exists max_duration_hours int not null default 4;

alter table settings
  drop constraint if exists settings_duration_range;

alter table settings
  add constraint settings_duration_range
  check (max_duration_hours between 1 and 12);

-- 하드코딩된 4시간 제약을 12시간 천장으로 교체한다.
alter table reservations drop constraint if exists max_duration;
alter table reservations drop constraint if exists max_duration_ceiling;

alter table reservations
  add constraint max_duration_ceiling
  check (ends_at - starts_at <= interval '12 hours');


-- -------------------------------------------------------------
-- create_reservation — settings 의 길이 제한을 검사하는 판으로 교체.
-- 003 의 본문과 같고, 주간 상한 검사 앞에 길이 검사만 추가된다.
-- -------------------------------------------------------------
create or replace function public.create_reservation(
  p_team_name text,
  p_pin       text,
  p_room_id   uuid,
  p_starts_at timestamptz,
  p_ends_at   timestamptz,
  p_memo      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_name       text;
  v_team_id    uuid;
  v_room_id    uuid;
  v_err        jsonb;
  v_max        int;
  v_max_dur    int;
  v_opens_at   timestamptz;
  v_count      int;
  v_week_start timestamp;
  v_id         uuid;
  v_constraint text;
  v_new_team   boolean := false;
begin
  v_name := nullif(btrim(coalesce(p_team_name, '')), '');
  if v_name is null or char_length(v_name) > 20 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TEAM_NAME');
  end if;

  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PIN_FORMAT');
  end if;

  if char_length(coalesce(p_memo, '')) > 100 then
    return jsonb_build_object('ok', false, 'code', 'MEMO_TOO_LONG');
  end if;

  select booking_opens_at, max_reservations_per_week, max_duration_hours
    into v_opens_at, v_max, v_max_dur
    from settings where id = 1;

  -- 길이 제한. UI 가 이미 막지만 서버가 다시 확인한다.
  if p_ends_at - p_starts_at > make_interval(hours => v_max_dur) then
    return jsonb_build_object('ok', false, 'code', 'DURATION_LIMIT', 'limit', v_max_dur);
  end if;

  -- Task 7. 시계는 서버 것만 믿는다.
  if v_opens_at is not null and now() < v_opens_at then
    return jsonb_build_object(
      'ok', false, 'code', 'NOT_OPEN_YET',
      'retry_after', ceil(extract(epoch from (v_opens_at - now())))::int
    );
  end if;

  v_room_id := p_room_id;
  if v_room_id is null then
    select id into v_room_id
      from rooms where is_active
     order by sort_order, name limit 1;
  end if;

  if not exists (select 1 from rooms where id = v_room_id and is_active) then
    return jsonb_build_object('ok', false, 'code', 'ROOM_NOT_FOUND');
  end if;

  select id into v_team_id from teams where name = v_name;

  if v_team_id is null then
    -- 신규 팀: 검증할 기존 PIN 이 없으므로 시도 제한을 적용하지 않는다.
    begin
      insert into teams (name, pin_hash)
      values (v_name, crypt(p_pin, gen_salt('bf', 10)))
      returning id into v_team_id;
      v_new_team := true;
    exception when unique_violation then
      -- 같은 이름이 동시에 생성된 경우. 기존 팀으로 취급하고 PIN 을 검증한다.
      select id into v_team_id from teams where name = v_name;
      v_err := verify_team_pin(v_team_id, p_pin);
      if v_err is not null then return v_err; end if;
    end;
  else
    v_err := verify_team_pin(v_team_id, p_pin);
    if v_err is not null then return v_err; end if;
  end if;

  -- Task 3.3 주간 상한.
  -- "집계 후 insert" 구조는 그 자체로 race 가 있고, EXCLUDE 제약과 달리
  -- DB 가 대신 막아주지 않는다. 팀 행을 잠가 같은 팀의 동시 제출만 직렬화한다.
  perform 1 from teams where id = v_team_id for update;

  -- 주 경계는 Asia/Seoul 기준 월요일 00:00 ~ 다음 월요일 00:00.
  v_week_start := date_trunc('week', p_starts_at at time zone 'Asia/Seoul');

  select count(*) into v_count
    from reservations
   where team_id = v_team_id
     and canceled_at is null
     and starts_at >= (v_week_start at time zone 'Asia/Seoul')
     and starts_at <  ((v_week_start + interval '7 days') at time zone 'Asia/Seoul');

  if v_count >= v_max then
    return jsonb_build_object('ok', false, 'code', 'WEEK_LIMIT', 'limit', v_max);
  end if;

  begin
    insert into reservations (room_id, team_id, starts_at, ends_at, memo)
    values (
      v_room_id, v_team_id, p_starts_at, p_ends_at,
      nullif(btrim(coalesce(p_memo, '')), '')
    )
    returning id into v_id;
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'code', 'OVERLAP');
    when check_violation then
      get stacked diagnostics v_constraint = constraint_name;
      return jsonb_build_object('ok', false, 'code', 'INVALID_TIME',
                                'constraint', v_constraint);
  end;

  return jsonb_build_object(
    'ok', true,
    'reservation_id', v_id,
    'team_id', v_team_id,
    'new_team', v_new_team
  );
end;
$fn$;


-- -------------------------------------------------------------
-- update_reservation — 시간을 옮길 때도 같은 길이 제한을 적용한다.
-- -------------------------------------------------------------
create or replace function public.update_reservation(
  p_reservation_id uuid,
  p_pin            text,
  p_starts_at      timestamptz,
  p_ends_at        timestamptz,
  p_memo           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_team_id    uuid;
  v_starts_at  timestamptz;
  v_canceled   timestamptz;
  v_err        jsonb;
  v_max_dur    int;
  v_constraint text;
begin
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PIN_FORMAT');
  end if;

  if char_length(coalesce(p_memo, '')) > 100 then
    return jsonb_build_object('ok', false, 'code', 'MEMO_TOO_LONG');
  end if;

  select max_duration_hours into v_max_dur from settings where id = 1;

  if p_ends_at - p_starts_at > make_interval(hours => v_max_dur) then
    return jsonb_build_object('ok', false, 'code', 'DURATION_LIMIT', 'limit', v_max_dur);
  end if;

  select team_id, starts_at, canceled_at
    into v_team_id, v_starts_at, v_canceled
    from reservations
   where id = p_reservation_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;

  v_err := verify_team_pin(v_team_id, p_pin);
  if v_err is not null then return v_err; end if;

  if v_canceled is not null then
    return jsonb_build_object('ok', false, 'code', 'ALREADY_CANCELED');
  end if;

  if v_starts_at <= now() then
    return jsonb_build_object('ok', false, 'code', 'ALREADY_STARTED');
  end if;

  -- 주간 상한은 재검사하지 않는다. 건수가 늘지 않는 수정이기 때문이다.
  begin
    update reservations
       set starts_at = p_starts_at,
           ends_at   = p_ends_at,
           memo      = nullif(btrim(coalesce(p_memo, '')), '')
     where id = p_reservation_id;
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'code', 'OVERLAP');
    when check_violation then
      get stacked diagnostics v_constraint = constraint_name;
      return jsonb_build_object('ok', false, 'code', 'INVALID_TIME',
                                'constraint', v_constraint);
  end;

  return jsonb_build_object('ok', true);
end;
$fn$;


-- 003 에서 준 실행 권한은 create or replace 후에도 유지되지만,
-- 재실행 안전성을 위해 명시적으로 다시 준다.
revoke execute on function
  public.create_reservation(text, text, uuid, timestamptz, timestamptz, text) from public;
grant execute on function
  public.create_reservation(text, text, uuid, timestamptz, timestamptz, text) to anon, authenticated;

revoke execute on function
  public.update_reservation(uuid, text, timestamptz, timestamptz, text) from public;
grant execute on function
  public.update_reservation(uuid, text, timestamptz, timestamptz, text) to anon, authenticated;
