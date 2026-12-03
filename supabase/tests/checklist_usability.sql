-- 010 (30분 단위·5시간) / 011 (예약자·취소자) 검증.
\set QUIET on
\pset pager off
set client_min_messages = notice;
set search_path = public, extensions;

create or replace function t_err(label text, stmt text, expect text) returns void as $$
declare v_state text; v_con text; v_got text;
begin
  begin
    execute stmt;
    v_state := '00000'; v_con := '';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_con = constraint_name;
  end;
  v_got := v_state || case when v_con <> '' then '/'||v_con else '' end;
  if v_got = expect then raise notice 'PASS  % [%]', label, v_got;
  else raise notice 'FAIL  %  expected=% got=%', label, expect, v_got;
  end if;
end $$ language plpgsql;

create or replace function t_code(label text, stmt text, expect text) returns void as $$
declare v_res jsonb; v_got text;
begin
  begin
    execute stmt into v_res;
    v_got := coalesce(v_res->>'code', case when (v_res->>'ok')::boolean then 'OK' else '?' end);
  exception when others then
    get stacked diagnostics v_got = returned_sqlstate;
    v_got := 'RAISED:' || v_got || ' ' || sqlerrm;
  end;
  if v_got = expect then raise notice 'PASS  % [%]', label, v_got;
  else raise notice 'FAIL  %  expected=% got=%', label, expect, v_got;
  end if;
end $$ language plpgsql;

create or replace function t_eq(label text, got text, expect text) returns void as $$
begin
  if got is not distinct from expect then raise notice 'PASS  % [%]', label, got;
  else raise notice 'FAIL  %  expected=% got=%', label, expect, got;
  end if;
end $$ language plpgsql;

\set ROOM '(select id from rooms order by sort_order limit 1)'

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 010 적용 전 데이터 ====='; end $$;

select t_eq('기존 정시 예약 2건이 010/011 적용 후에도 남아 있음',
  (select count(*)::text from reservations_public where starts_at::date = '2027-01-04'), '2');
select t_eq('기존 예약의 booked_by 는 null',
  (select booked_by from reservations_public where team_name = '기존팀'), null);

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 010. 30분 슬롯 (원시 insert) ====='; end $$;

insert into teams (name, color) values ('슬롯팀', 'indigo') on conflict do nothing;

select t_err('19:30–21:30 → 허용',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-05 19:30+09', '2027-01-05 21:30+09')$$, '00000');

select t_err('19:15 시작 → slot_aligned',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-06 19:15+09', '2027-01-06 21:00+09')$$, '23514/slot_aligned');

select t_err('22:45 종료 → slot_aligned',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-06 19:00+09', '2027-01-06 22:45+09')$$, '23514/slot_aligned');

select t_err('초가 섞인 10:00:30 → slot_aligned',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-06 10:00:30+09', '2027-01-06 11:00+09')$$, '23514/slot_aligned');

select t_err('밀리초 10:00:00.5 → slot_aligned',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-06 10:00:00.5+09', '2027-01-06 11:00+09')$$, '23514/slot_aligned');

select t_err('21:30 바로 붙여 시작 → 허용 (반개구간)',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-05 21:30+09', '2027-01-05 22:00+09')$$, '00000');

select t_err('19:00–20:00 (19:30 예약과 30분 겹침) → no_overlap',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-05 19:00+09', '2027-01-05 20:00+09')$$, '23P01/no_overlap');

select t_err('23:30–24:00 → 허용 (자정 종료)',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-05 23:30+09', '2027-01-06 00:00+09')$$, '00000');

select t_err('08:30 시작 → within_open_hours',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-07 08:30+09', '2027-01-07 10:00+09')$$, '23514/within_open_hours');

select t_err('09:00–09:30 → 허용',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms order by sort_order limit 1), (select id from teams where name='슬롯팀'),
            '2027-01-07 09:00+09', '2027-01-07 09:30+09')$$, '00000');

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 010. 최대 5시간 (RPC) ====='; end $$;

select t_eq('settings.max_duration_hours = 5',
  (select max_duration_hours::text from settings where id = 1), '5');

select t_code('5시간 (17:00–22:00) → OK',
  $$select create_reservation(p_team_name => '길게팀', p_room_id => null, p_starts_at => '2027-01-08 17:00+09', p_ends_at => '2027-01-08 22:00+09', p_memo => null, p_color => null, p_booked_by => '홍길동')$$, 'OK');

select t_code('5시간 30분 → DURATION_LIMIT',
  $$select create_reservation(p_team_name => '길게팀', p_room_id => null, p_starts_at => '2027-01-09 12:00+09', p_ends_at => '2027-01-09 17:30+09', p_memo => null, p_color => null, p_booked_by => '홍길동')$$, 'DURATION_LIMIT');

select t_code('30분 단위 RPC (19:30–21:00) → OK',
  $$select create_reservation(p_team_name => '반시간팀', p_room_id => null, p_starts_at => '2027-01-09 19:30+09', p_ends_at => '2027-01-09 21:00+09', p_memo => null, p_color => null, p_booked_by => '김철수')$$, 'OK');

select t_code('15분 단위 RPC → INVALID_TIME',
  $$select create_reservation(p_team_name => '반시간팀', p_room_id => null, p_starts_at => '2027-01-09 10:15+09', p_ends_at => '2027-01-09 11:00+09', p_memo => null, p_color => null, p_booked_by => '김철수')$$, 'INVALID_TIME');

select t_code('수정으로 30분 이동 (19:30→20:00 시작) → OK',
  $$select update_reservation(p_reservation_id => (select id from reservations_public where team_name='반시간팀' limit 1), p_starts_at => '2027-01-09 20:00+09', p_ends_at => '2027-01-09 21:30+09', p_memo => null, p_color => null)$$, 'OK');

select t_code('수정으로 5시간 30분 → DURATION_LIMIT',
  $$select update_reservation(p_reservation_id => (select id from reservations_public where team_name='반시간팀' limit 1), p_starts_at => '2027-01-09 15:00+09', p_ends_at => '2027-01-09 20:30+09', p_memo => null, p_color => null)$$, 'DURATION_LIMIT');

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 011. 예약자 이름 ====='; end $$;

select t_eq('7인자 예약의 booked_by 가 뷰에 보임',
  (select booked_by from reservations_public where team_name='길게팀'), '홍길동');

select t_code('예약자 앞뒤 공백 → 다듬어 저장',
  $$select create_reservation(p_team_name => '공백팀', p_room_id => null, p_starts_at => '2027-01-10 10:00+09', p_ends_at => '2027-01-10 11:00+09', p_memo => null, p_color => null, p_booked_by => '  이영희  ')$$, 'OK');
select t_eq('  이영희   → 이영희',
  (select booked_by from reservations_public where team_name='공백팀'), '이영희');

select t_code('예약자 빈 문자열 → null 로 저장 (옛 화면 호환)',
  $$select create_reservation(p_team_name => '빈예약자팀', p_room_id => null, p_starts_at => '2027-01-10 12:00+09', p_ends_at => '2027-01-10 13:00+09', p_memo => null, p_color => null, p_booked_by => '   ')$$, 'OK');
select t_eq('빈 예약자 → null',
  (select booked_by from reservations_public where team_name='빈예약자팀'), null);

select t_code('예약자 21자 → INVALID_BOOKER',
  $$select create_reservation(p_team_name => '긴이름팀', p_room_id => null, p_starts_at => '2027-01-10 14:00+09', p_ends_at => '2027-01-10 15:00+09', p_memo => null, p_color => null, p_booked_by => repeat('가', 21))$$, 'INVALID_BOOKER');

select t_code('6인자 (옛 화면) → OK, 래퍼 경유',
  $$select create_reservation(p_team_name => '옛화면팀', p_room_id => null, p_starts_at => '2027-01-10 16:00+09', p_ends_at => '2027-01-10 17:00+09', p_memo => null, p_color => null)$$, 'OK');
select t_eq('6인자 예약의 booked_by 는 null',
  (select booked_by from reservations_public where team_name='옛화면팀'), null);

select t_code('p_pin 래퍼 → OK',
  $$select create_reservation(p_team_name => '핀래퍼팀', p_pin => '1234', p_room_id => null, p_starts_at => '2027-01-10 18:00+09', p_ends_at => '2027-01-10 19:00+09', p_memo => null, p_color => null)$$, 'OK');

select t_code('7인자 겹침 → OVERLAP',
  $$select create_reservation(p_team_name => '겹침팀', p_room_id => null, p_starts_at => '2027-01-10 18:30+09', p_ends_at => '2027-01-10 19:30+09', p_memo => null, p_color => null, p_booked_by => '누구')$$, 'OVERLAP');

select t_eq('create_reservation 오버로드 수 (6인자, 7인자, p_pin 래퍼)',
  (select count(*)::text from pg_proc where proname = 'create_reservation'
     and pronamespace = 'public'::regnamespace), '3');

select t_eq('7인자 함수에는 기본값이 없다 (6인자 호출과 모호해지지 않게)',
  (select pronargdefaults::text from pg_proc where proname = 'create_reservation'
     and pronamespace = 'public'::regnamespace and pronargs = 7
     and proargnames[7] = 'p_booked_by'), '0');

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 011. 취소한 사람 기록 ====='; end $$;

select t_code('cancel_reservation_as 이름 없이 → INVALID_BOOKER',
  $$select cancel_reservation_as((select id from reservations_public where team_name='공백팀'), '  ')$$, 'INVALID_BOOKER');

select t_code('cancel_reservation_as → OK',
  $$select cancel_reservation_as((select id from reservations_public where team_name='공백팀'), '박취소')$$, 'OK');

select t_eq('취소자 기록됨',
  (select r.canceled_by from reservations r join teams t on t.id = r.team_id where t.name='공백팀'), '박취소');
select t_eq('취소된 예약은 뷰에서 사라짐',
  (select count(*)::text from reservations_public where team_name='공백팀'), '0');

select t_code('다시 취소 → ALREADY_CANCELED',
  $$select cancel_reservation_as((select r.id from reservations r join teams t on t.id = r.team_id where t.name='공백팀'), '박취소')$$, 'ALREADY_CANCELED');

select t_code('없는 예약 → NOT_FOUND',
  $$select cancel_reservation_as(gen_random_uuid(), '박취소')$$, 'NOT_FOUND');

select t_code('옛 cancel_reservation(uuid) 도 계속 동작',
  $$select cancel_reservation((select id from reservations_public where team_name='옛화면팀'))$$, 'OK');

select t_eq('취소된 자리에 30분 단위로 다시 예약 가능',
  (select (create_reservation(p_team_name => '재예약팀', p_room_id => null, p_starts_at => '2027-01-10 16:00+09', p_ends_at => '2027-01-10 16:30+09', p_memo => null, p_color => null, p_booked_by => '재예약'))->>'ok'),
  'true');

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 011. 권한 ====='; end $$;

select t_eq('anon 은 7인자 create 실행 불가',
  has_function_privilege('anon', 'public.create_reservation(text, uuid, timestamptz, timestamptz, text, text, text)', 'execute')::text, 'false');
select t_eq('anon 은 cancel_reservation_as 실행 불가',
  has_function_privilege('anon', 'public.cancel_reservation_as(uuid, text)', 'execute')::text, 'false');
select t_eq('authenticated 는 cancel_reservation_as 실행 불가',
  has_function_privilege('authenticated', 'public.cancel_reservation_as(uuid, text)', 'execute')::text, 'false');
select t_eq('service_role 은 7인자 create 실행 가능',
  has_function_privilege('service_role', 'public.create_reservation(text, uuid, timestamptz, timestamptz, text, text, text)', 'execute')::text, 'true');
select t_eq('service_role 은 cancel_reservation_as 실행 가능',
  has_function_privilege('service_role', 'public.cancel_reservation_as(uuid, text)', 'execute')::text, 'true');
select t_eq('service_role 은 뷰의 booked_by 조회 가능',
  has_column_privilege('service_role', 'public.reservations_public', 'booked_by', 'select')::text, 'true');
select t_eq('anon 은 뷰 조회 불가',
  has_table_privilege('anon', 'public.reservations_public', 'select')::text, 'false');

do $$ begin raise notice ''; raise notice '===== 끝 ====='; end $$;
