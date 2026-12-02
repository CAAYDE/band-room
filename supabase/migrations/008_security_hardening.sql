-- -------------------------------------------------------------
-- 008 — 보안 보강 (지금 배포된 앱을 깨지 않는 것만)
--
-- 1) verify_team_pin 을 외부에서 부르지 못하게 한다.
--    003 의 `revoke ... from public` 만으로는 부족했다. Supabase 는 public 스키마의
--    새 함수에 anon/authenticated 실행 권한을 '따로' 준다. 그래서 이 함수가
--    /rest/v1/rpc/verify_team_pin 으로 열려 있었고, 남아 있는 옛 4자리 PIN 해시를
--    하나씩 맞혀볼 수 있는 통로였다. 예약 RPC 는 이 함수를 쓰지 않는다
--    (006 이후 PIN 을 받지 않고, p_pin 호환 래퍼도 PIN 을 무시한다).
--
-- 2) 지난 시각으로의 예약·이동을 DB 에서 막는다. 지금까지는 화면만 막고 있었다.
--    check_violation 으로 던지므로 RPC 가 INVALID_TIME(not_in_past) 로 바꿔 돌려준다.
--
-- 3) 로그인 시도 제한. 같은 IP(해시)에서 15분에 10번 틀리면 잠시 막는다.
--
-- 4) reservations_public 뷰의 쓰기 권한 정리 (조인 뷰라 원래 쓸 수 없지만 명시한다).
--
-- anon 의 예약 RPC·조회 권한은 여기서 건드리지 않는다. 서버가 아직 anon 키로 DB 를
-- 부르기 때문이다. 서버가 secret 키로 바뀐 뒤 009 에서 닫는다.
-- -------------------------------------------------------------

-- 1) -----------------------------------------------------------
revoke execute on function public.verify_team_pin(uuid, text) from public, anon, authenticated;
-- 안쪽에서만 쓰는 계산 함수. 호출하는 RPC 는 소유자 권한으로 돌기 때문에 영향이 없다.
revoke execute on function public.booking_open_at(timestamptz) from public, anon, authenticated;


-- 2) -----------------------------------------------------------
create or replace function public.reject_past_start()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if new.starts_at <= now() then
    raise exception 'starts_at is in the past'
      using errcode = 'check_violation', constraint = 'not_in_past';
  end if;
  return new;
end;
$fn$;

revoke execute on function public.reject_past_start() from public, anon, authenticated;

drop trigger if exists reservations_not_in_past on reservations;
-- 시각이 바뀔 때만 검사한다. 취소(canceled_at 만 변경)나 메모 수정은 통과해야 한다.
create trigger reservations_not_in_past
  before insert or update of starts_at on reservations
  for each row
  execute function public.reject_past_start();


-- 3) -----------------------------------------------------------
create table if not exists login_failures (
  id        bigint generated always as identity primary key,
  -- IP 원문은 저장하지 않는다. 서버가 SHA-256 으로 해시해서 넘긴다.
  key_hash  text not null,
  at        timestamptz not null default now()
);

create index if not exists login_failures_key_at on login_failures (key_hash, at);

alter table login_failures enable row level security;
-- 정책을 만들지 않는다. 아래 함수로만 다룬다.

-- 막혀 있으면 남은 초, 아니면 0.
create or replace function public.login_blocked_for(p_key text)
returns int
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_count  int;
  v_oldest timestamptz;
begin
  select count(*), min(at) into v_count, v_oldest
    from (
      select at from login_failures
       where key_hash = p_key and at > now() - interval '15 minutes'
       order by at desc
       limit 10
    ) recent;

  if v_count < 10 then
    return 0;
  end if;
  return greatest(1, ceil(extract(epoch from (v_oldest + interval '15 minutes' - now())))::int);
end;
$fn$;

create or replace function public.login_record_failure(p_key text)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if p_key is null or char_length(p_key) <> 64 then
    return;
  end if;
  insert into login_failures (key_hash) values (p_key);
  -- 표가 무한히 자라지 않게 오래된 기록을 지운다.
  delete from login_failures where at < now() - interval '1 day';
end;
$fn$;

create or replace function public.login_clear_failures(p_key text)
returns void
language sql
security definer
set search_path = public
as $fn$
  delete from login_failures where key_hash = p_key;
$fn$;

revoke execute on function public.login_blocked_for(text)    from public, authenticated;
revoke execute on function public.login_record_failure(text) from public, authenticated;
revoke execute on function public.login_clear_failures(text) from public, authenticated;
-- 009 전까지는 서버가 anon 키를 쓰므로 anon 에게 연다. 009 에서 회수한다.
grant execute on function public.login_blocked_for(text)    to anon, service_role;
grant execute on function public.login_record_failure(text) to anon, service_role;
grant execute on function public.login_clear_failures(text) to anon, service_role;


-- 4) -----------------------------------------------------------
revoke insert, update, delete, truncate on public.reservations_public from anon, authenticated;
