-- =============================================================
-- Task 3 / 3.1 / 3.2 / 3.3 — RPC
--
-- ★ 설계상 가장 중요한 결정: 이 함수들은 업무 오류를 raise 하지 않고
--   jsonb 로 "반환"한다.
--
--   PostgREST 는 RPC 한 번을 트랜잭션 하나로 감싼다. 따라서 함수가
--   raise exception 으로 끝나면 그 트랜잭션 전체가 롤백되고,
--   방금 올려둔 pin_attempts.fail_count 증가분까지 같이 사라진다.
--   즉 "raise exception 'INVALID_PIN'" 방식으로는 PIN 시도 제한이
--   영원히 5회에 도달하지 못한다 — 잠금이 조용히 무력화된다.
--
--   그래서 계약을 이렇게 둔다:
--     성공 → {"ok": true, ...}
--     실패 → {"ok": false, "code": "...", ...}   (트랜잭션은 커밋된다)
--   진짜 예외적인 오류만 raise 되어 500 으로 올라간다.
--
--   겹침 판정만은 여전히 DB 몫이다. EXCLUDE 제약이 던지는 23P01 을
--   함수 안에서 잡아 {"ok": false, "code": "OVERLAP"} 으로 바꿔줄 뿐,
--   "빈 시간인지 조회 후 insert" 하는 코드는 어디에도 없다.
-- =============================================================


-- -------------------------------------------------------------
-- 공통 헬퍼. 성공하면 null, 실패하면 오류 jsonb 를 반환한다.
-- anon 에게 직접 노출하지 않는다(PIN 오라클이 되므로).
-- -------------------------------------------------------------
create or replace function public.verify_team_pin(p_team_id uuid, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_locked_until timestamptz;
  v_hash         text;
  v_fail         int;
begin
  -- 같은 팀에 대한 동시 시도를 직렬화한다. 행이 없으면 잠글 것도 없다.
  select locked_until into v_locked_until
    from pin_attempts
   where team_id = p_team_id
     for update;

  -- 잠금이 최우선. 올바른 PIN 이어도 잠금 중이면 통과시키지 않는다.
  if v_locked_until is not null and v_locked_until > now() then
    return jsonb_build_object(
      'ok', false,
      'code', 'LOCKED',
      'retry_after', ceil(extract(epoch from (v_locked_until - now())))::int
    );
  end if;

  select pin_hash into v_hash from teams where id = p_team_id;
  if v_hash is null then
    return jsonb_build_object('ok', false, 'code', 'TEAM_NOT_FOUND');
  end if;

  if v_hash = crypt(p_pin, v_hash) then
    -- 성공: 카운터 초기화. 행이 없을 수 있으므로 반드시 upsert.
    insert into pin_attempts (team_id, fail_count, locked_until)
    values (p_team_id, 0, null)
    on conflict (team_id) do update
      set fail_count = 0, locked_until = null;
    return null;
  end if;

  -- 실패: 행이 없던 팀도 첫 실패부터 세어야 하므로 update 가 아니라 upsert.
  insert into pin_attempts (team_id, fail_count)
  values (p_team_id, 1)
  on conflict (team_id) do update
    set fail_count = pin_attempts.fail_count + 1
  returning fail_count into v_fail;

  if v_fail >= 5 then
    update pin_attempts
       set fail_count = 0,
           locked_until = now() + interval '10 minutes'
     where team_id = p_team_id;
    return jsonb_build_object('ok', false, 'code', 'LOCKED', 'retry_after', 600);
  end if;

  return jsonb_build_object('ok', false, 'code', 'INVALID_PIN', 'remaining', 5 - v_fail);
end;
$fn$;


-- -------------------------------------------------------------
-- Task 3 / 3.3 — 예약 생성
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

  select booking_opens_at, max_reservations_per_week
    into v_opens_at, v_max
    from settings where id = 1;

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
-- Task 3 — 예약 취소
-- -------------------------------------------------------------
create or replace function public.cancel_reservation(
  p_reservation_id uuid,
  p_pin            text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $fn$
declare
  v_team_id   uuid;
  v_starts_at timestamptz;
  v_canceled  timestamptz;
  v_err       jsonb;
begin
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PIN_FORMAT');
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

  update reservations set canceled_at = now() where id = p_reservation_id;

  return jsonb_build_object('ok', true);
end;
$fn$;


-- -------------------------------------------------------------
-- Task 3.1 — 예약 수정
-- 겹침 검사를 직접 구현하지 않는다. EXCLUDE 제약이 UPDATE 에도 적용되며
-- 자기 자신은 비교 대상에서 제외되므로, 시간을 그대로 둔 메모 수정은
-- 자기 충돌을 일으키지 않는다.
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
  v_constraint text;
begin
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PIN_FORMAT');
  end if;

  if char_length(coalesce(p_memo, '')) > 100 then
    return jsonb_build_object('ok', false, 'code', 'MEMO_TOO_LONG');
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


-- -------------------------------------------------------------
-- 실행 권한. 함수는 기본적으로 PUBLIC 에 EXECUTE 가 열리므로 명시적으로 정리한다.
-- -------------------------------------------------------------
revoke execute on function public.verify_team_pin(uuid, text) from public;

revoke execute on function
  public.create_reservation(text, text, uuid, timestamptz, timestamptz, text) from public;
grant execute on function
  public.create_reservation(text, text, uuid, timestamptz, timestamptz, text) to anon, authenticated;

revoke execute on function public.cancel_reservation(uuid, text) from public;
grant  execute on function public.cancel_reservation(uuid, text) to anon, authenticated;

revoke execute on function
  public.update_reservation(uuid, text, timestamptz, timestamptz, text) from public;
grant execute on function
  public.update_reservation(uuid, text, timestamptz, timestamptz, text) to anon, authenticated;
