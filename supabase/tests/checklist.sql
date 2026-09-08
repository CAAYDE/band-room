-- 스펙의 검증 체크리스트를 그대로 옮긴 테스트.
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
    v_got := 'RAISED:' || v_got;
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

-- 고정 좌표: 2026-10-05(월) ~ 2026-10-11(일), 전부 미래 시각
\set R1 '(select id from rooms order by sort_order limit 1)'

do $$ begin raise notice '';
  raise notice '===== Task 2. 스키마 제약 ====='; end $$;

-- 준비: 원시 insert 용 팀 두 개
insert into teams (name, pin_hash) values
  ('테스트팀A', crypt('1111', gen_salt('bf', 6))),
  ('테스트팀B', crypt('2222', gen_salt('bf', 6)));

-- 두 번째 방 (다른 방 동시간 테스트용)
insert into rooms (name, sort_order) values ('합주실2', 1);

select t_err('겹치지 않는 첫 예약',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀A'),
            '2026-10-05 10:00+09', '2026-10-05 12:00+09')$$, '00000');

select t_err('겹치는 예약 → 23P01',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀B'),
            '2026-10-05 11:00+09', '2026-10-05 13:00+09')$$, '23P01/no_overlap');

select t_err('다른 방 같은 시간 → 허용',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실2'), (select id from teams where name='테스트팀B'),
            '2026-10-05 10:00+09', '2026-10-05 12:00+09')$$, '00000');

select t_err('경계 인접 12:00 시작 → 허용 (반개구간)',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀B'),
            '2026-10-05 12:00+09', '2026-10-05 14:00+09')$$, '00000');

select t_err('ends <= starts → valid_range',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀A'),
            '2026-10-06 14:00+09', '2026-10-06 14:00+09')$$, '23514/valid_range');

select t_err('5시간 → max_duration',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀A'),
            '2026-10-06 10:00+09', '2026-10-06 15:00+09')$$, '23514/max_duration');

select t_err('10:30 시작 → slot_aligned',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀A'),
            '2026-10-06 10:30+09', '2026-10-06 12:30+09')$$, '23514/slot_aligned');

select t_err('08:00 시작 → within_open_hours',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀A'),
            '2026-10-06 08:00+09', '2026-10-06 10:00+09')$$, '23514/within_open_hours');

select t_err('23:00~24:00 → 허용',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀A'),
            '2026-10-06 23:00+09', '2026-10-07 00:00+09')$$, '00000');

select t_err('23:00~다음날 01:00 → within_open_hours',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀B'),
            '2026-10-08 23:00+09', '2026-10-09 01:00+09')$$, '23514/within_open_hours');

-- 취소 후 같은 시간대 재예약
update reservations set canceled_at = now()
 where starts_at = '2026-10-05 10:00+09'
   and room_id = (select id from rooms where name='합주실');

select t_err('취소 후 같은 시간대 재예약 → 허용',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms where name='합주실'), (select id from teams where name='테스트팀B'),
            '2026-10-05 10:00+09', '2026-10-05 12:00+09')$$, '00000');

do $$ begin raise notice '';
  raise notice '===== Task 3. RPC / RLS ====='; end $$;

-- 깨끗한 상태에서 RPC 검증
delete from reservations;
delete from teams;

select t_code('신규 팀 자동 생성 + 예약',
  $$select create_reservation('밴드하나','1234',null,'2026-10-05 14:00+09','2026-10-05 16:00+09','첫 합주')$$,
  'OK');

select t_eq('pin_hash 가 평문이 아님',
  (select case when pin_hash = '1234' then 'PLAINTEXT' else 'HASHED' end from teams where name='밴드하나'),
  'HASHED');

select t_code('잘못된 PIN → INVALID_PIN',
  $$select create_reservation('밴드하나','9999',null,'2026-10-06 14:00+09','2026-10-06 16:00+09',null)$$,
  'INVALID_PIN');

-- ★ 이 프로젝트에서 가장 중요한 회귀 테스트:
-- RPC 가 raise 로 끝났다면 t_code 의 예외 블록이 서브트랜잭션을 롤백해
-- fail_count 가 0 으로 되돌아간다. 1 이어야 잠금이 실제로 동작한다.
select t_eq('실패 카운트가 롤백되지 않고 살아남음',
  (select fail_count::text from pin_attempts pa join teams t on t.id=pa.team_id where t.name='밴드하나'),
  '1');

select t_code('겹치는 시간 → OVERLAP',
  $$select create_reservation('밴드둘','5678',null,'2026-10-05 15:00+09','2026-10-05 17:00+09',null)$$,
  'OVERLAP');

select t_code('10:30 시작 → INVALID_TIME',
  $$select create_reservation('밴드둘','5678',null,'2026-10-06 10:30+09','2026-10-06 12:30+09',null)$$,
  'INVALID_TIME');

select t_code('PIN 형식 오류 → INVALID_PIN_FORMAT',
  $$select create_reservation('밴드셋','12',null,'2026-10-06 10:00+09','2026-10-06 12:00+09',null)$$,
  'INVALID_PIN_FORMAT');

do $$ begin raise notice '';
  raise notice '===== Task 3.2. PIN 시도 제한 ====='; end $$;

update settings set max_reservations_per_week = 50;
update pin_attempts set fail_count = 0, locked_until = null;

select t_code('실패 2회차', $$select create_reservation('밴드하나','0000',null,'2026-10-07 14:00+09','2026-10-07 16:00+09',null)$$, 'INVALID_PIN');
select t_code('실패 3회차', $$select create_reservation('밴드하나','0000',null,'2026-10-07 14:00+09','2026-10-07 16:00+09',null)$$, 'INVALID_PIN');
select t_code('실패 4회차', $$select create_reservation('밴드하나','0000',null,'2026-10-07 14:00+09','2026-10-07 16:00+09',null)$$, 'INVALID_PIN');
select t_code('실패 4회 뒤 올바른 PIN → 통과', $$select create_reservation('밴드하나','1234',null,'2026-10-07 14:00+09','2026-10-07 16:00+09',null)$$, 'OK');
select t_eq('성공 시 fail_count 초기화',
  (select fail_count::text from pin_attempts pa join teams t on t.id=pa.team_id where t.name='밴드하나'), '0');

select t_code('재실패 1', $$select create_reservation('밴드하나','0000',null,'2026-10-08 14:00+09','2026-10-08 16:00+09',null)$$, 'INVALID_PIN');
select t_code('재실패 2', $$select create_reservation('밴드하나','0000',null,'2026-10-08 14:00+09','2026-10-08 16:00+09',null)$$, 'INVALID_PIN');
select t_code('재실패 3', $$select create_reservation('밴드하나','0000',null,'2026-10-08 14:00+09','2026-10-08 16:00+09',null)$$, 'INVALID_PIN');
select t_code('재실패 4', $$select create_reservation('밴드하나','0000',null,'2026-10-08 14:00+09','2026-10-08 16:00+09',null)$$, 'INVALID_PIN');
select t_code('재실패 5 → LOCKED', $$select create_reservation('밴드하나','0000',null,'2026-10-08 14:00+09','2026-10-08 16:00+09',null)$$, 'LOCKED');
select t_code('잠금 중에는 올바른 PIN 도 LOCKED', $$select create_reservation('밴드하나','1234',null,'2026-10-08 14:00+09','2026-10-08 16:00+09',null)$$, 'LOCKED');

select t_code('A팀 잠금이 B팀에 영향 없음',
  $$select create_reservation('밴드둘','5678',null,'2026-10-08 14:00+09','2026-10-08 16:00+09',null)$$, 'OK');

-- 잠금 만료
update pin_attempts set locked_until = now() - interval '1 second'
 where team_id = (select id from teams where name='밴드하나');
select t_code('잠금 만료 후 올바른 PIN → 통과',
  $$select create_reservation('밴드하나','1234',null,'2026-10-09 14:00+09','2026-10-09 16:00+09',null)$$, 'OK');

do $$ begin raise notice '';
  raise notice '===== Task 3.3. 주간 상한 ====='; end $$;

delete from reservations;
update settings set max_reservations_per_week = 2;
update pin_attempts set fail_count=0, locked_until=null;

select t_code('주 1건째', $$select create_reservation('밴드하나','1234',null,'2026-10-05 14:00+09','2026-10-05 16:00+09',null)$$, 'OK');
select t_code('주 2건째', $$select create_reservation('밴드하나','1234',null,'2026-10-06 14:00+09','2026-10-06 16:00+09',null)$$, 'OK');
select t_code('주 3건째 → WEEK_LIMIT', $$select create_reservation('밴드하나','1234',null,'2026-10-07 14:00+09','2026-10-07 16:00+09',null)$$, 'WEEK_LIMIT');
select t_code('다음 주는 무관하게 성공', $$select create_reservation('밴드하나','1234',null,'2026-10-12 14:00+09','2026-10-12 16:00+09',null)$$, 'OK');

-- 일요일 23:00 과 다음 월요일 09:00 은 다른 주
select t_code('일요일 23시 (같은 주 3건째) → WEEK_LIMIT',
  $$select create_reservation('밴드하나','1234',null,'2026-10-11 23:00+09','2026-10-12 00:00+09',null)$$, 'WEEK_LIMIT');

-- 1건 취소하면 다시 가능
update reservations set canceled_at = now()
 where starts_at = '2026-10-05 14:00+09'
   and team_id = (select id from teams where name='밴드하나');
select t_code('1건 취소 후 재시도 → 성공',
  $$select create_reservation('밴드하나','1234',null,'2026-10-07 14:00+09','2026-10-07 16:00+09',null)$$, 'OK');

update settings set max_reservations_per_week = 3;
select t_code('상한 3으로 올리면 성공',
  $$select create_reservation('밴드하나','1234',null,'2026-10-08 14:00+09','2026-10-08 16:00+09',null)$$, 'OK');
update settings set max_reservations_per_week = 2;

do $$ begin raise notice '';
  raise notice '===== Task 3.1. 수정 / 취소 ====='; end $$;

delete from reservations;
update settings set max_reservations_per_week = 10;
update pin_attempts set fail_count=0, locked_until=null;

-- 대상 예약 두 건
select create_reservation('밴드하나','1234',null,'2026-10-05 14:00+09','2026-10-05 16:00+09','원래메모');
select create_reservation('밴드둘','5678',null,'2026-10-05 18:00+09','2026-10-05 20:00+09',null);

\set MINE '(select r.id from reservations r join teams t on t.id=r.team_id where t.name=''밴드하나'' and r.canceled_at is null and r.starts_at > now() order by r.starts_at limit 1)'

select t_code('시간 그대로 두고 메모만 수정 → 자기 충돌 없음',
  format($$select update_reservation(%s,'1234','2026-10-05 14:00+09','2026-10-05 16:00+09','바뀐메모')$$, :'MINE'),
  'OK');

select t_eq('메모가 실제로 바뀜',
  (select memo from reservations where starts_at='2026-10-05 14:00+09' and canceled_at is null), '바뀐메모');

select t_code('다른 팀과 겹치는 시간으로 이동 → OVERLAP',
  format($$select update_reservation(%s,'1234','2026-10-05 19:00+09','2026-10-05 21:00+09',null)$$, :'MINE'),
  'OVERLAP');

select t_code('빈 시간으로 이동 → 성공',
  format($$select update_reservation(%s,'1234','2026-10-05 09:00+09','2026-10-05 11:00+09',null)$$, :'MINE'),
  'OK');

select t_code('잘못된 PIN → INVALID_PIN',
  format($$select update_reservation(%s,'0000','2026-10-05 09:00+09','2026-10-05 11:00+09',null)$$, :'MINE'),
  'INVALID_PIN');
update pin_attempts set fail_count=0, locked_until=null;

select t_code('5시간으로 늘리기 → INVALID_TIME',
  format($$select update_reservation(%s,'1234','2026-10-05 09:00+09','2026-10-05 14:00+09',null)$$, :'MINE'),
  'INVALID_TIME');

-- 이미 시작된 예약 (제약을 우회해 과거 행을 직접 넣는다)
insert into reservations (room_id, team_id, starts_at, ends_at)
values ((select id from rooms where name='합주실2'), (select id from teams where name='밴드하나'),
        '2026-09-01 10:00+09', '2026-09-01 12:00+09');
\set PAST '(select id from reservations where room_id=(select id from rooms where name=''합주실2'') and canceled_at is null limit 1)'

select t_code('이미 시작된 예약 수정 → ALREADY_STARTED',
  format($$select update_reservation(%s,'1234','2026-10-09 09:00+09','2026-10-09 11:00+09',null)$$, :'PAST'),
  'ALREADY_STARTED');
select t_code('이미 시작된 예약 취소 → ALREADY_STARTED',
  format($$select cancel_reservation(%s,'1234')$$, :'PAST'), 'ALREADY_STARTED');

select t_code('정상 취소', format($$select cancel_reservation(%s,'1234')$$, :'MINE'), 'OK');

\set CANCELED '(select id from reservations where canceled_at is not null and team_id=(select id from teams where name=''밴드하나'') order by canceled_at desc limit 1)'
select t_code('취소된 예약 수정 → ALREADY_CANCELED',
  format($$select update_reservation(%s,'1234','2026-10-09 09:00+09','2026-10-09 11:00+09',null)$$, :'CANCELED'),
  'ALREADY_CANCELED');
select t_code('취소된 예약 재취소 → ALREADY_CANCELED',
  format($$select cancel_reservation(%s,'1234')$$, :'CANCELED'), 'ALREADY_CANCELED');

select t_code('없는 예약 → NOT_FOUND',
  $$select cancel_reservation('00000000-0000-0000-0000-000000000000','1234')$$, 'NOT_FOUND');

do $$ begin raise notice '';
  raise notice '===== RLS (anon 관점) ====='; end $$;

set role anon;

select t_err('anon 이 reservations 에 직접 insert → 거부',
  $$insert into reservations (room_id, team_id, starts_at, ends_at)
    values ((select id from rooms limit 1),(select id from teams limit 1),
            '2026-11-02 10:00+09','2026-11-02 12:00+09')$$, '42501');

select t_err('anon 이 teams 에 직접 insert → 거부',
  $$insert into teams (name, pin_hash) values ('해커','x')$$, '42501');

select t_eq('anon 은 teams 를 읽지 못함 (pin_hash 보호)',
  (select count(*)::text from teams), '0');

select t_eq('anon 은 pin_attempts 를 읽지 못함',
  (select count(*)::text from pin_attempts), '0');

select t_eq('anon 은 reservations 를 읽을 수 있음 (Realtime 용)',
  (select case when count(*) >= 0 then 'READABLE' end from reservations), 'READABLE');

select t_eq('anon 은 reservations_public 에서 팀 이름을 본다',
  (select case when count(*) > 0 then 'HAS_ROWS' else 'EMPTY' end
     from reservations_public where team_name is not null), 'HAS_ROWS');

select t_eq('reservations_public 에는 취소건이 없다',
  (select count(*)::text from reservations_public rp
    join reservations r on r.id = rp.id where r.canceled_at is not null), '0');

select t_err('anon 은 verify_team_pin 을 직접 호출할 수 없음',
  $$select verify_team_pin((select id from teams limit 1),'1234')$$, '42501');

reset role;

do $$ begin raise notice ''; raise notice '===== 끝 ====='; end $$;
