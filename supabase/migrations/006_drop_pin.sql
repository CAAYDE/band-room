-- -------------------------------------------------------------
-- 006 — 팀 PIN 제거
--
-- 사이트 전체에 공용 비밀번호가 걸리면서(1단계) 이 앱에 들어온 사람은
-- 이미 부원이다. 부원끼리는 신뢰하기로 했으므로 팀마다 PIN 을 또 받을
-- 이유가 없다.
--
-- PIN 의 비용이 잘못된 곳에 걸려 있던 것도 이유다.
--   * PIN 을 요구하던 순간 : 예약 생성 (가장 자주 하는 일)
--   * PIN 이 실제로 지키던 것 : 취소/수정 (드물게 하는 일)
-- 취소·수정은 화면의 확인 절차로 대신한다. 팀 이름과 시간을 눈으로 확인하고
-- 누르게 하면 오터치는 대부분 걸러진다.
--
-- teams.pin_hash 와 pin_attempts 는 지우지 않는다. 되돌릴 일이 생겼을 때
-- 데이터가 남아 있는 편이 낫고, 남아 있어도 아무도 읽지 않는다.
-- (teams 에는 select 정책이 없어 anon 은 어차피 0행을 본다.)
-- -------------------------------------------------------------

alter table teams alter column pin_hash drop not null;


-- -------------------------------------------------------------
-- create_reservation — PIN 을 받지 않는다.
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

  if char_length(coalesce(p_memo, '')) > 100 then
    return jsonb_build_object('ok', false, 'code', 'MEMO_TOO_LONG');
  end if;

  if p_color is not null
     and p_color not in ('indigo','rose','amber','emerald','sky','violet','orange','teal') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COLOR');
  end if;

  select booking_opens_at, max_reservations_per_week, max_duration_hours
    into v_opens_at, v_max, v_max_dur
    from settings where id = 1;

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

  -- 주간 상한. null 이면 무제한이므로 집계 자체를 건너뛴다.
  if v_max is not null then
    perform 1 from teams where id = v_team_id for update;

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
-- update_reservation — PIN 을 받지 않는다.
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


-- -------------------------------------------------------------
-- cancel_reservation — PIN 을 받지 않는다.
-- 취소는 soft delete 라 잘못 눌러도 행은 남는다. 되살릴 근거가 된다.
-- -------------------------------------------------------------
create or replace function public.cancel_reservation(
  p_reservation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_starts_at timestamptz;
  v_canceled  timestamptz;
begin
  select starts_at, canceled_at
    into v_starts_at, v_canceled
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

  update reservations set canceled_at = now() where id = p_reservation_id;
  return jsonb_build_object('ok', true);
end;
$fn$;


-- -------------------------------------------------------------
-- 구 시그니처 호환 래퍼.
--
-- 이 마이그레이션과 새 코드 배포 사이에는 반드시 시간차가 생긴다. 그때
-- 이미 열려 있는 탭이나 아직 갱신되지 않은 배포는 p_pin 을 붙여 호출한다.
-- 예전 함수를 그냥 지우면 그 구간 동안 예약이 통째로 실패한다.
--
-- 그래서 PIN 을 받되 무시하고 새 함수로 넘기는 래퍼를 남긴다.
-- PostgREST 는 인자 '이름'으로 함수를 고르므로 p_pin 이 있으면 이쪽,
-- 없으면 새 함수로 정확히 갈린다. 모호해지지 않는다.
--
-- 배포가 안정되면 007 에서 이 래퍼들을 지운다.
-- -------------------------------------------------------------
create or replace function public.create_reservation(
  p_team_name text,
  p_pin       text,
  p_room_id   uuid,
  p_starts_at timestamptz,
  p_ends_at   timestamptz,
  p_memo      text default null,
  p_color     text default null
)
returns jsonb
language sql
security definer
set search_path = public, extensions
as $fn$
  select public.create_reservation(p_team_name, p_room_id, p_starts_at, p_ends_at, p_memo, p_color);
$fn$;

create or replace function public.update_reservation(
  p_reservation_id uuid,
  p_pin            text,
  p_starts_at      timestamptz,
  p_ends_at        timestamptz,
  p_memo           text default null,
  p_color          text default null
)
returns jsonb
language sql
security definer
set search_path = public, extensions
as $fn$
  select public.update_reservation(p_reservation_id, p_starts_at, p_ends_at, p_memo, p_color);
$fn$;

create or replace function public.cancel_reservation(
  p_reservation_id uuid,
  p_pin            text
)
returns jsonb
language sql
security definer
set search_path = public, extensions
as $fn$
  select public.cancel_reservation(p_reservation_id);
$fn$;

grant execute on function
  public.create_reservation(text, text, uuid, timestamptz, timestamptz, text, text) to anon, authenticated;
grant execute on function
  public.update_reservation(uuid, text, timestamptz, timestamptz, text, text) to anon, authenticated;
grant execute on function public.cancel_reservation(uuid, text) to anon, authenticated;

revoke execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text) from public;
grant execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text) to anon, authenticated;

revoke execute on function
  public.update_reservation(uuid, timestamptz, timestamptz, text, text) from public;
grant execute on function
  public.update_reservation(uuid, timestamptz, timestamptz, text, text) to anon, authenticated;

revoke execute on function public.cancel_reservation(uuid) from public;
grant  execute on function public.cancel_reservation(uuid) to anon, authenticated;
