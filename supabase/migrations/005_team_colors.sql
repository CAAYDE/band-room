-- -------------------------------------------------------------
-- 005 — 팀 색상 선택 + 주간 예약 횟수 제한 해제
--
-- 색은 hex 가 아니라 팔레트 키(text)로 저장한다.
-- 자유 입력 hex 를 받으면 다크 모드에서 글자가 안 읽히는 조합이 반드시 나오고,
-- 그때 대비를 보정할 방법이 없다. 키로 두면 클라이언트가 라이트/다크 각각에
-- 검증된 클래스를 매핑할 수 있다.
-- -------------------------------------------------------------

-- 8색 팔레트. 늘릴 때는 이 제약과 lib/colors.ts 를 함께 고친다.
alter table teams
  add column if not exists color text not null default 'indigo';

alter table teams drop constraint if exists teams_color_valid;
alter table teams
  add constraint teams_color_valid
  check (color in ('indigo','rose','amber','emerald','sky','violet','orange','teal'));

-- 기존 팀은 아무도 색을 고른 적이 없어 전부 indigo 가 된다.
-- 그러면 시간표가 예전과 똑같이 한 색으로 보이므로, 이름 해시로 팔레트에 흩뿌려
-- 처음부터 팀이 구분되게 한다. 이후 각 팀이 직접 고르면 그 값이 우선한다.
update teams
   set color = (array['indigo','rose','amber','emerald','sky','violet','orange','teal'])[
         (abs(hashtext(name)) % 8) + 1
       ];


-- -------------------------------------------------------------
-- 주간 예약 횟수 제한 해제.
--
-- 컬럼을 지우지 않고 nullable 로 바꾼 뒤 null 을 넣는다.
-- null = 무제한. 나중에 다시 켜고 싶으면 숫자만 넣으면 되고,
-- 컬럼을 지웠다가 되살리는 마이그레이션을 또 쓸 필요가 없다.
-- -------------------------------------------------------------
alter table settings alter column max_reservations_per_week drop not null;
alter table settings alter column max_reservations_per_week drop default;
update settings set max_reservations_per_week = null where id = 1;


-- -------------------------------------------------------------
-- 뷰에 팀 색을 실어 보낸다.
-- create or replace view 는 기존 컬럼 순서를 유지한 채 뒤에 추가하는 것만 허용된다.
-- -------------------------------------------------------------
create or replace view public.reservations_public as
  select r.id,
         r.room_id,
         r.team_id,
         t.name as team_name,
         r.starts_at,
         r.ends_at,
         r.memo,
         r.created_at,
         t.color as team_color
    from reservations r
    join teams t on t.id = r.team_id
   where r.canceled_at is null;

grant select on public.reservations_public to anon, authenticated;


-- -------------------------------------------------------------
-- create_reservation — 색 인자 추가, 주간 상한은 값이 있을 때만 검사.
--
-- 색은 팀 소유물이라 PIN 검증을 통과한 뒤에만 반영한다.
-- 인자를 생략하면(null) 기존 색을 그대로 둔다.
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
    -- 신규 팀: 검증할 기존 PIN 이 없으므로 시도 제한을 적용하지 않는다.
    begin
      insert into teams (name, pin_hash, color)
      values (v_name, crypt(p_pin, gen_salt('bf', 10)), coalesce(p_color, 'indigo'))
      returning id into v_team_id;
      v_new_team := true;
    exception when unique_violation then
      select id into v_team_id from teams where name = v_name;
      v_err := verify_team_pin(v_team_id, p_pin);
      if v_err is not null then return v_err; end if;
    end;
  else
    v_err := verify_team_pin(v_team_id, p_pin);
    if v_err is not null then return v_err; end if;
  end if;

  -- PIN 이 확인된 뒤에만 색을 바꾼다.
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
    'ok', true,
    'reservation_id', v_id,
    'team_id', v_team_id,
    'new_team', v_new_team
  );
end;
$fn$;


-- -------------------------------------------------------------
-- update_reservation — 수정 화면에서도 색을 바꿀 수 있게 한다.
-- -------------------------------------------------------------
create or replace function public.update_reservation(
  p_reservation_id uuid,
  p_pin            text,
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

  v_err := verify_team_pin(v_team_id, p_pin);
  if v_err is not null then return v_err; end if;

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
-- 권한.
-- 인자가 늘어 시그니처가 바뀌었으므로 예전 시그니처의 함수는 지운다.
-- (create or replace 는 인자가 다르면 새 함수를 만든다. 남겨두면 PostgREST 가
--  어느 쪽을 부를지 모호해져 실패한다.)
-- -------------------------------------------------------------
drop function if exists public.create_reservation(text, text, uuid, timestamptz, timestamptz, text);
drop function if exists public.update_reservation(uuid, text, timestamptz, timestamptz, text);

revoke execute on function
  public.create_reservation(text, text, uuid, timestamptz, timestamptz, text, text) from public;
grant execute on function
  public.create_reservation(text, text, uuid, timestamptz, timestamptz, text, text) to anon, authenticated;

revoke execute on function
  public.update_reservation(uuid, text, timestamptz, timestamptz, text, text) from public;
grant execute on function
  public.update_reservation(uuid, text, timestamptz, timestamptz, text, text) to anon, authenticated;
