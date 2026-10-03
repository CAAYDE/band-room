-- -------------------------------------------------------------
-- 007 — 반월(半月) 단위 예약 기간 + 자동 오픈
--
-- 운영 방식: 매달 1~15일, 16일~말일을 한 기간으로 묶어 받는다.
-- 각 기간은 시작일 '전날 17:00 (KST)' 에 자동으로 열린다.
--   예) 10/1~10/15 기간 → 9/30 17:00 오픈
--       10/16~10/31 기간 → 10/15 17:00 오픈
-- 아직 열리지 않은 기간의 날짜는 예약도, 그리로의 이동도 할 수 없다.
--
-- 바뀌는 것
--   * create_reservation / update_reservation 이 위 규칙으로 오픈 여부를 판정한다.
--   * settings.booking_opens_at 은 더 이상 읽지 않는다. (컬럼은 남겨둔다)
--   * 팀당 주간 상한 검사를 제거한다. (005 에서 이미 null=무제한이었다)
--
-- 오픈 시각(전날 17:00)을 바꾸려면 아래 booking_open_at 한 곳만 고치면 된다.
-- 화면 쪽 계산(lib/time.ts 의 bookingOpensAt)도 같은 규칙이므로 함께 고친다.
-- -------------------------------------------------------------


-- 해당 시각이 속한 기간의 오픈 시각.
create or replace function public.booking_open_at(p_starts_at timestamptz)
returns timestamptz
language sql
stable
set search_path = public
as $fn$
  with d as (
    select (p_starts_at at time zone 'Asia/Seoul')::date as day
  ),
  p as (
    select case
             when extract(day from day) <= 15 then date_trunc('month', day)::date
             else date_trunc('month', day)::date + 15
           end as period_start
      from d
  )
  -- 기간 시작일의 전날 17:00 (KST)
  select ((period_start - 1)::timestamp + interval '17 hours') at time zone 'Asia/Seoul' from p;
$fn$;

revoke execute on function public.booking_open_at(timestamptz) from public;


-- -------------------------------------------------------------
-- create_reservation — 기간 오픈 판정 + 주간 상한 제거
-- -------------------------------------------------------------
create or replace function public.create_reservation(
  p_team_name text,
  p_room_id   uuid,
  p_starts_at timestamptz,
  p_ends_at   timestamptz,
  p_memo      text default null,
  p_color     text default null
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
  v_max_dur    int;
  v_opens_at   timestamptz;
  v_id         uuid;
  v_constraint text;
  v_new_team   boolean := false;
begin
  v_name := nullif(btrim(coalesce(p_team_name, '')), '');
  if v_name is null or char_length(v_name) > 20 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TEAM_NAME');
  end if;

  if char_length(coalesce(p_memo, '')) > 100 then
    return jsonb_build_object('ok', false, 'code', 'MEMO_TOO_LONG');
  end if;

  if p_color is not null
     and p_color not in ('indigo','rose','amber','emerald','sky','violet','orange','teal') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COLOR');
  end if;

  select max_duration_hours into v_max_dur from settings where id = 1;

  if p_ends_at - p_starts_at > make_interval(hours => v_max_dur) then
    return jsonb_build_object('ok', false, 'code', 'DURATION_LIMIT', 'limit', v_max_dur);
  end if;

  -- 시계는 서버 것만 믿는다.
  v_opens_at := booking_open_at(p_starts_at);
  if now() < v_opens_at then
    return jsonb_build_object(
      'ok', false, 'code', 'NOT_OPEN_YET',
      'retry_after', ceil(extract(epoch from (v_opens_at - now())))::int,
      'opens_at', v_opens_at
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
    begin
      insert into teams (name, color) values (v_name, coalesce(p_color, 'indigo'))
      returning id into v_team_id;
      v_new_team := true;
    exception when unique_violation then
      -- 같은 이름이 동시에 만들어진 경우. 기존 팀으로 취급한다.
      select id into v_team_id from teams where name = v_name;
    end;
  end if;

  if p_color is not null and not v_new_team then
    update teams set color = p_color where id = v_team_id;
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
    'ok', true, 'reservation_id', v_id, 'team_id', v_team_id, 'new_team', v_new_team
  );
end;
$fn$;


-- -------------------------------------------------------------
-- update_reservation — 아직 열리지 않은 기간으로의 이동을 막는다.
-- (이게 없으면 열린 기간의 예약을 만든 뒤 먼 미래로 옮겨 우회할 수 있다)
-- -------------------------------------------------------------
create or replace function public.update_reservation(
  p_reservation_id uuid,
  p_starts_at      timestamptz,
  p_ends_at        timestamptz,
  p_memo           text default null,
  p_color          text default null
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
  v_max_dur    int;
  v_opens_at   timestamptz;
  v_constraint text;
begin
  if char_length(coalesce(p_memo, '')) > 100 then
    return jsonb_build_object('ok', false, 'code', 'MEMO_TOO_LONG');
  end if;

  if p_color is not null
     and p_color not in ('indigo','rose','amber','emerald','sky','violet','orange','teal') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COLOR');
  end if;

  select max_duration_hours into v_max_dur from settings where id = 1;

  if p_ends_at - p_starts_at > make_interval(hours => v_max_dur) then
    return jsonb_build_object('ok', false, 'code', 'DURATION_LIMIT', 'limit', v_max_dur);
  end if;

  v_opens_at := booking_open_at(p_starts_at);
  if now() < v_opens_at then
    return jsonb_build_object(
      'ok', false, 'code', 'NOT_OPEN_YET',
      'retry_after', ceil(extract(epoch from (v_opens_at - now())))::int,
      'opens_at', v_opens_at
    );
  end if;

  select team_id, starts_at, canceled_at
    into v_team_id, v_starts_at, v_canceled
    from reservations
   where id = p_reservation_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;

  if v_canceled is not null then
    return jsonb_build_object('ok', false, 'code', 'ALREADY_CANCELED');
  end if;

  if v_starts_at <= now() then
    return jsonb_build_object('ok', false, 'code', 'ALREADY_STARTED');
  end if;

  if p_color is not null then
    update teams set color = p_color where id = v_team_id;
  end if;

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

-- create or replace 는 기존 권한을 유지하지만, 명시해 두는 편이 안전하다.
revoke execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text) from public;
grant execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text) to anon, authenticated;

revoke execute on function
  public.update_reservation(uuid, timestamptz, timestamptz, text, text) from public;
grant execute on function
  public.update_reservation(uuid, timestamptz, timestamptz, text, text) to anon, authenticated;
