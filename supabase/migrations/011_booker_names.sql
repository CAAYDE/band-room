-- -------------------------------------------------------------
-- 011 — 예약자 이름 / 취소한 사람 기록
--
-- 왜
--   밴드 댓글에서는 작성자 이름이 곧 "누구에게 연락하면 되는지"였다.
--   "20시부터 두시간만 쓰겠습니다" 같은 양보·협상도 그 이름을 보고 했다.
--   팀 이름만 남는 지금은 그 정보가 사라진다. PIN 도 없어서(006) 누가 취소했는지도 모른다.
--
-- 바뀌는 것
--   * reservations.booked_by   : 예약한 사람 이름 (선택 컬럼, 20자)
--   * reservations.canceled_by : 취소한 사람 이름 (선택 컬럼, 20자)
--   * reservations_public 뷰 끝에 booked_by 추가
--   * create_reservation(7인자, p_booked_by 포함) 추가
--       - 기존 6인자 함수는 새 함수로 넘기는 래퍼가 된다. (배포 시간차 동안 옛 화면 호환)
--   * cancel_reservation_as(p_reservation_id, p_canceled_by) 추가
--
-- 함수 시그니처를 이렇게 고른 이유 (시행착오 기록: docs/usability-worklog.md)
--   * create_reservation 에 기본값 있는 p_booked_by 를 덧붙이면, 옛 화면처럼 6개 인자로
--     부를 때 6인자 함수와 7인자 함수가 둘 다 맞아 PostgREST 가 함수를 고르지 못한다.
--     그래서 새 7인자 함수에는 기본값을 하나도 두지 않는다. 6개로 부르면 옛 것,
--     7개로 부르면 새 것으로만 갈린다.
--   * p_booked_by 를 앞쪽에 두면 타입 순서가 p_pin 래퍼 (text,text,uuid,...) 와 같아져
--     Postgres 가 같은 함수로 본다. 그래서 맨 뒤에 둔다.
--   * cancel_reservation(uuid, text) 는 p_pin 래퍼가 이미 쓰고 있다. 같은 타입으로
--     만들 수 없으므로 이름을 cancel_reservation_as 로 따로 둔다.
--
-- 권한
--   009 이후 새 함수는 기본으로 아무도 실행할 수 없다. service_role 에만 연다.
--
-- 배포 순서: 011 적용 → 코드 배포. (새 코드는 7인자 함수와 booked_by 컬럼을 쓴다)
-- -------------------------------------------------------------

alter table reservations
  add column if not exists booked_by   text,
  add column if not exists canceled_by text;

alter table reservations drop constraint if exists booked_by_len;
alter table reservations
  add constraint booked_by_len check (booked_by is null or char_length(booked_by) between 1 and 20);

alter table reservations drop constraint if exists canceled_by_len;
alter table reservations
  add constraint canceled_by_len check (canceled_by is null or char_length(canceled_by) between 1 and 20);


-- 뷰: create or replace view 는 컬럼을 '끝에 추가'하는 것만 허용한다.
create or replace view public.reservations_public as
  select r.id,
         r.room_id,
         r.team_id,
         t.name as team_name,
         r.starts_at,
         r.ends_at,
         r.memo,
         r.created_at,
         t.color as team_color,
         r.booked_by
    from reservations r
    join teams t on t.id = r.team_id
   where r.canceled_at is null;


-- -------------------------------------------------------------
-- create_reservation (7인자) — 본체
-- 007 의 6인자 함수와 같은 규칙 + booked_by 저장.
-- -------------------------------------------------------------
create or replace function public.create_reservation(
  p_team_name text,
  p_room_id   uuid,
  p_starts_at timestamptz,
  p_ends_at   timestamptz,
  p_memo      text,
  p_color     text,
  p_booked_by text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_name       text;
  v_booker     text;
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

  v_booker := nullif(btrim(coalesce(p_booked_by, '')), '');
  if v_booker is not null and char_length(v_booker) > 20 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BOOKER');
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
      select id into v_team_id from teams where name = v_name;
    end;
  end if;

  if p_color is not null and not v_new_team then
    update teams set color = p_color where id = v_team_id;
  end if;

  begin
    insert into reservations (room_id, team_id, starts_at, ends_at, memo, booked_by)
    values (
      v_room_id, v_team_id, p_starts_at, p_ends_at,
      nullif(btrim(coalesce(p_memo, '')), ''),
      v_booker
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


-- 6인자 (007) → 7인자 래퍼. 옛 화면은 예약자 없이 들어온다.
create or replace function public.create_reservation(
  p_team_name text,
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
  select public.create_reservation(
    p_team_name, p_room_id, p_starts_at, p_ends_at, p_memo, p_color, null::text
  );
$fn$;


-- -------------------------------------------------------------
-- cancel_reservation_as — 누가 취소했는지 남긴다.
-- -------------------------------------------------------------
create or replace function public.cancel_reservation_as(
  p_reservation_id uuid,
  p_canceled_by    text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_by        text;
  v_starts_at timestamptz;
  v_canceled  timestamptz;
begin
  v_by := nullif(btrim(coalesce(p_canceled_by, '')), '');
  if v_by is null or char_length(v_by) > 20 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BOOKER');
  end if;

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

  update reservations
     set canceled_at = now(), canceled_by = v_by
   where id = p_reservation_id;
  return jsonb_build_object('ok', true);
end;
$fn$;


-- 권한 --------------------------------------------------------
revoke execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text, text)
  from public, anon, authenticated;
grant execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text, text)
  to service_role;

-- 6인자 래퍼는 009 에서 준 권한이 create or replace 로 유지된다. 명시만 해 둔다.
revoke execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text)
  to service_role;

revoke execute on function public.cancel_reservation_as(uuid, text)
  from public, anon, authenticated;
grant execute on function public.cancel_reservation_as(uuid, text) to service_role;
