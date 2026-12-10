-- 012 (길이·공백 제약, security_invoker 뷰, 전체 공개 정책 삭제) 검증.
-- run_all.sh 가 checklist_usability.sql 다음에 돌린다. 단독으로도 돌 수 있게 도우미를 다시 만든다.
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

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 012. 팀 이름 (원시 insert) ====='; end $$;

select t_err('공백 한 칸 → team_name_len', $$insert into teams (name, color) values (' ', 'indigo')$$, '23514/team_name_len');
select t_err('빈 문자열 → team_name_len', $$insert into teams (name, color) values ('', 'indigo')$$, '23514/team_name_len');
select t_err('앞 공백 → team_name_len', $$insert into teams (name, color) values (' 앞공백', 'indigo')$$, '23514/team_name_len');
select t_err('뒤 공백 → team_name_len', $$insert into teams (name, color) values ('뒤공백 ', 'indigo')$$, '23514/team_name_len');
select t_err('21자 → team_name_len', $$insert into teams (name, color) values (repeat('가', 21), 'indigo')$$, '23514/team_name_len');
select t_err('한글 20자 → 허용 (글자 수로 센다)', $$insert into teams (name, color) values (repeat('나', 20), 'indigo')$$, '00000');
select t_err('가운데 공백 → 허용', $$insert into teams (name, color) values ('가운데 공백', 'indigo')$$, '00000');

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 012. 예약자·취소자·메모 (원시 update) ====='; end $$;

insert into teams (name, color) values ('제약팀', 'indigo') on conflict do nothing;
insert into reservations (room_id, team_id, starts_at, ends_at)
  values ((select id from rooms order by sort_order limit 1), (select id from teams where name = '제약팀'),
          '2027-01-12 10:00+09', '2027-01-12 11:00+09');

select t_err('booked_by 공백 한 칸 → booked_by_len',
  $$update reservations set booked_by = ' ' where team_id = (select id from teams where name = '제약팀')$$, '23514/booked_by_len');
select t_err('booked_by 앞 공백 → booked_by_len',
  $$update reservations set booked_by = ' 이름' where team_id = (select id from teams where name = '제약팀')$$, '23514/booked_by_len');
select t_err('booked_by 21자 → booked_by_len',
  $$update reservations set booked_by = repeat('가', 21) where team_id = (select id from teams where name = '제약팀')$$, '23514/booked_by_len');
select t_err('booked_by 20자 → 허용',
  $$update reservations set booked_by = repeat('가', 20) where team_id = (select id from teams where name = '제약팀')$$, '00000');
select t_err('booked_by null → 허용 (옛 예약)',
  $$update reservations set booked_by = null where team_id = (select id from teams where name = '제약팀')$$, '00000');

select t_err('canceled_by 공백 한 칸 → canceled_by_len',
  $$update reservations set canceled_by = ' ' where team_id = (select id from teams where name = '제약팀')$$, '23514/canceled_by_len');
select t_err('canceled_by 뒤 공백 → canceled_by_len',
  $$update reservations set canceled_by = '이름 ' where team_id = (select id from teams where name = '제약팀')$$, '23514/canceled_by_len');

select t_err('memo 101자 → memo_len',
  $$update reservations set memo = repeat('메', 101) where team_id = (select id from teams where name = '제약팀')$$, '23514/memo_len');
select t_err('memo 100자 → 허용',
  $$update reservations set memo = repeat('메', 100) where team_id = (select id from teams where name = '제약팀')$$, '00000');
select t_err('memo null → 허용',
  $$update reservations set memo = null where team_id = (select id from teams where name = '제약팀')$$, '00000');

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 012. 정상 경로(RPC)는 그대로 ====='; end $$;

select t_code('앞뒤 공백 팀 이름 → OK (함수가 다듬는다)',
  $$select create_reservation(p_team_name => '  트림팀  ', p_room_id => null, p_starts_at => '2027-01-12 12:00+09', p_ends_at => '2027-01-12 13:00+09', p_memo => '   ', p_color => null, p_booked_by => '  최트림  ')$$, 'OK');
select t_eq('팀 이름은 다듬어서 저장', (select count(*)::text from teams where name = '트림팀'), '1');
select t_eq('예약자도 다듬어서 저장', (select booked_by from reservations_public where team_name = '트림팀'), '최트림');
select t_eq('공백 메모는 null', (select coalesce(memo, '<null>') from reservations_public where team_name = '트림팀'), '<null>');
select t_code('메모 101자 → 함수가 먼저 거절 (제약 오류가 새지 않음)',
  $$select create_reservation(p_team_name => '트림팀', p_room_id => null, p_starts_at => '2027-01-12 14:00+09', p_ends_at => '2027-01-12 15:00+09', p_memo => repeat('메', 101), p_color => null, p_booked_by => '최트림')$$, 'MEMO_TOO_LONG');
select t_code('공백 팀 이름 → 함수가 먼저 거절',
  $$select create_reservation(p_team_name => '   ', p_room_id => null, p_starts_at => '2027-01-12 14:00+09', p_ends_at => '2027-01-12 15:00+09', p_memo => null, p_color => null, p_booked_by => '최트림')$$, 'INVALID_TEAM_NAME');
select t_code('공백 취소자 → 함수가 먼저 거절',
  $$select cancel_reservation_as((select id from reservations_public where team_name = '트림팀'), '   ')$$, 'INVALID_BOOKER');
select t_code('앞뒤 공백 취소자 → OK (다듬어서 저장)',
  $$select cancel_reservation_as((select id from reservations_public where team_name = '트림팀'), '  박취소  ')$$, 'OK');
select t_eq('취소자도 다듬어서 저장',
  (select r.canceled_by from reservations r join teams t on t.id = r.team_id where t.name = '트림팀'), '박취소');

-- ===========================================================================
do $$ begin raise notice ''; raise notice '===== 012. 뷰·RLS ====='; end $$;

select t_eq('뷰 security_invoker',
  (select array_to_string(reloptions, ',') from pg_class where oid = 'public.reservations_public'::regclass), 'security_invoker=true');
select t_eq('public 스키마 RLS 정책 0개', (select count(*)::text from pg_policies where schemaname = 'public'), '0');
select t_eq('anon 뷰 조회 권한 없음', has_table_privilege('anon', 'public.reservations_public', 'select')::text, 'false');
select t_eq('authenticated 뷰 조회 권한 없음', has_table_privilege('authenticated', 'public.reservations_public', 'select')::text, 'false');
select t_eq('service_role 뷰 조회 권한 있음', has_table_privilege('service_role', 'public.reservations_public', 'select')::text, 'true');

-- 앱 경로: service_role(BYPASSRLS)로 invoker 뷰를 읽으면 행이 보인다.
begin;
set local role service_role;
select (select count(*) from public.reservations_public) > 0 as svc_sees_rows \gset
rollback;
select t_eq('service_role 은 invoker 뷰에서 행을 본다 (앱 경로)', :'svc_sees_rows', 't');

-- 누가 anon·authenticated 에 GRANT 를 다시 줘도: 정책이 없으니 RLS 가 전부 막는다.
begin;
grant select on public.reservations, public.teams, public.rooms, public.settings, public.reservations_public
  to anon, authenticated;
set local role anon;
select (select count(*) from public.reservations_public) as anon_view,
       (select count(*) from public.reservations)        as anon_resv,
       (select count(*) from public.teams)               as anon_teams,
       (select count(*) from public.rooms)               as anon_rooms \gset
reset role;
set local role authenticated;
select (select count(*) from public.reservations_public) as auth_view \gset
rollback;

select t_eq('GRANT 재부여 시 anon 뷰 0행', :'anon_view', '0');
select t_eq('GRANT 재부여 시 anon reservations 0행', :'anon_resv', '0');
select t_eq('GRANT 재부여 시 anon teams 0행', :'anon_teams', '0');
select t_eq('GRANT 재부여 시 anon rooms 0행', :'anon_rooms', '0');
select t_eq('GRANT 재부여 시 authenticated 뷰 0행', :'auth_view', '0');
select t_eq('GRANT 실험은 롤백됨', has_table_privilege('anon', 'public.reservations', 'select')::text, 'false');
select t_eq('대조: 행은 실제로 있다', ((select count(*) from reservations_public) > 0)::text, 'true');

do $$ begin raise notice ''; raise notice '===== 012 끝 ====='; end $$;
