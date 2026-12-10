-- -------------------------------------------------------------
-- 012 — 길이·공백 제약을 테이블에도, 뷰와 RLS 를 "키가 바뀌어도 닫힌" 상태로
--
-- 왜
--   서버는 RLS 를 우회하는 secret key(service_role)를 쓴다. 그래서 지금까지 방어는
--   "anon·authenticated 에 권한이 없다(009)" + "RPC 안의 검사" 두 가지였다.
--   어느 하나가 바뀌면(키를 anon 으로 바꿈, 누가 GRANT 를 다시 줌, RPC 를 거치지 않는 쓰기)
--   그 뒤에 있는 것이 없었다. (SECURITY.md 2026-12-10 점검과 후속 리뷰)
--
-- 바뀌는 것
--   1) 길이·공백 제약
--      * reservations.memo       : null 이거나 100자 이하                 (memo_len)
--      * teams.name              : 앞뒤 공백 없음 + 1~20자                (team_name_len)
--      * reservations.booked_by  : null 이거나 앞뒤 공백 없음 + 1~20자    (booked_by_len, 011 교체)
--      * reservations.canceled_by: 위와 같음                              (canceled_by_len, 011 교체)
--      "name = btrim(name)" 이 붙어 있어 " "(공백 한 칸) 같은 이름은 들어갈 수 없다.
--      char_length 는 글자 수라 한글도 1글자로 센다.
--      함수 안 검사는 그대로 둔다 (함수가 btrim 한 값을 넣으므로 정상 경로는 걸리지 않는다).
--
--   2) reservations_public 뷰: security_invoker = true
--      지금 뷰는 소유자(postgres) 권한으로 돌아 RLS 를 보지 않는다. invoker 로 바꾸면
--      부르는 역할이 밑 테이블(reservations, teams)의 권한과 RLS 를 직접 통과해야 한다.
--      service_role 은 원래 RLS 를 우회하므로 앱 동작은 같다.
--      뷰의 anon·authenticated 권한도 한 번 더 회수한다 (009 에서 이미 없음, 재실행 안전).
--      주의: 나중에 "create or replace view" 로 뷰를 다시 정의하면 옵션이 초기화된다.
--            그때는 반드시 "with (security_invoker = true)" 를 붙인다.
--
--   3) 002 의 "누구나 전부 읽기" 정책 3개 삭제 (rooms, settings, reservations; using (true))
--      009 이후 anon 에 테이블 권한이 없어서 쓰이지 않는 정책이다. 하지만 누가 GRANT 를
--      다시 주면 그 순간 예약 전체(booked_by 실명 포함)가 REST 로 열린다. 지운다.
--      정책이 없으면 RLS 는 anon·authenticated 에게 "전부 거부"다.
--      service_role 은 RLS 를 우회하고, security definer 함수는 테이블 소유자 권한이라 영향 없다.
--      → 보안 어드바이저 INFO "RLS Enabled No Policy" 가 3건 → 6건이 된다. 의도다 (SECURITY.md 3번 표).
--
--   뷰에서 team_id·created_at 컬럼은 빼지 않는다. 앱은 이미 고르지 않고(코드),
--   뷰를 읽을 수 있는 건 service_role 뿐이다. 컬럼을 빼려면 뷰를 drop 후 다시 만들어야 해서
--   얻는 것보다 위험이 크다.
--
-- 기존 데이터 (2026-12-10 운영 확인)
--   memo 100자 초과 0건, teams.name 3~10자, 이름·예약자·취소자 중 앞뒤 공백/빈 값 0건.
--   아래 사전 점검이 위반 행을 찾으면 아무것도 바꾸지 않고 멈춘다.
--
-- 배포 순서: 상관없음 (코드 변경과 독립). 트랜잭션 하나로 실행된다.
-- -------------------------------------------------------------

begin;

do $$
declare
  v_memo int; v_name int; v_booker int; v_canceler int;
begin
  select count(*) into v_memo from reservations where char_length(memo) > 100;
  select count(*) into v_name from teams
   where name <> btrim(name) or char_length(name) not between 1 and 20;
  select count(*) into v_booker from reservations
   where booked_by is not null and (booked_by <> btrim(booked_by) or char_length(booked_by) not between 1 and 20);
  select count(*) into v_canceler from reservations
   where canceled_by is not null and (canceled_by <> btrim(canceled_by) or char_length(canceled_by) not between 1 and 20);
  if v_memo + v_name + v_booker + v_canceler > 0 then
    raise exception '012 중단: 제약을 어기는 기존 행 (memo %, teams.name %, booked_by %, canceled_by %)',
      v_memo, v_name, v_booker, v_canceler;
  end if;
end
$$;

-- 1) 길이·공백 ------------------------------------------------
alter table reservations drop constraint if exists memo_len;
alter table reservations
  add constraint memo_len check (memo is null or char_length(memo) <= 100);

alter table teams drop constraint if exists team_name_len;
alter table teams
  add constraint team_name_len check (name = btrim(name) and char_length(name) between 1 and 20);

alter table reservations drop constraint if exists booked_by_len;
alter table reservations
  add constraint booked_by_len check (
    booked_by is null or (booked_by = btrim(booked_by) and char_length(booked_by) between 1 and 20));

alter table reservations drop constraint if exists canceled_by_len;
alter table reservations
  add constraint canceled_by_len check (
    canceled_by is null or (canceled_by = btrim(canceled_by) and char_length(canceled_by) between 1 and 20));

-- 2) 뷰 -------------------------------------------------------
alter view public.reservations_public set (security_invoker = true);
revoke all on public.reservations_public from public, anon, authenticated;
grant select on public.reservations_public to service_role;

-- 3) 쓰이지 않는 전체 공개 정책 -------------------------------
drop policy if exists "read rooms"        on rooms;
drop policy if exists "read settings"     on settings;
drop policy if exists "read reservations" on reservations;

commit;

-- 확인용 (적용 후 실행) — 모두 기대값이면 끝
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conname in ('memo_len','team_name_len','booked_by_len','canceled_by_len');   -- 4행
--   select reloptions from pg_class where oid = 'public.reservations_public'::regclass; -- {security_invoker=true}
--   select count(*) from pg_policies where schemaname = 'public';                       -- 0
--   select has_table_privilege('anon', 'public.reservations_public', 'select');        -- false
--   그리고 사이트에서 시간표가 보이는지 (service_role 로 읽히는지) 한 번 연다.
