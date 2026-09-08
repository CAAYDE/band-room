-- =============================================================
-- Task 3. RLS
-- 쓰기는 어떤 테이블에도 정책으로 열지 않는다.
-- 모든 쓰기는 003의 security definer RPC로만 이뤄진다.
-- =============================================================

alter table rooms        enable row level security;
alter table teams        enable row level security;
alter table settings     enable row level security;
alter table reservations enable row level security;
alter table pin_attempts enable row level security;

drop policy if exists "read rooms"        on rooms;
drop policy if exists "read teams"        on teams;
drop policy if exists "read settings"     on settings;
drop policy if exists "read reservations" on reservations;

create policy "read rooms"    on rooms    for select using (true);
create policy "read settings" on settings for select using (true);

-- reservations 는 anon 이 직접 select 할 수 있어야 한다.
-- Supabase Realtime 의 postgres_changes 가 구독자의 RLS 를 그대로 적용하기 때문에,
-- 이 정책이 없으면 실시간 갱신 이벤트가 클라이언트에 전달되지 않는다.
create policy "read reservations" on reservations for select using (true);

-- teams 와 pin_attempts 에는 select 정책을 만들지 않는다.
--   * teams  : 정책을 열면 pin_hash 컬럼이 그대로 노출된다. RLS 는 행 단위이지 열 단위가
--              아니므로 "이름만 공개"가 불가능하다. 4자리 PIN + bcrypt(cost 6) 해시는
--              한 번 유출되면 오프라인에서 즉시 역산된다.
--   * pin_attempts : 잠금 상태를 클라이언트가 관측할 이유가 없다.
-- RLS 를 켜고 정책이 없으면 anon 은 0행을 보며, security definer RPC 와 아래 뷰는
-- 정책을 우회하므로 정상 동작한다.

-- -------------------------------------------------------------
-- 타임테이블이 실제로 읽는 유일한 통로.
-- security_invoker 를 켜지 않으므로 뷰 소유자 권한으로 실행되어
-- teams 에 정책이 없어도 팀 이름을 join 해 올 수 있다.
-- canceled_at is null 필터를 뷰에 박아두어 호출부에서 빠뜨릴 수 없게 한다.
-- (Supabase Security Advisor 가 security definer view 로 경고할 수 있으나,
--  pin_hash 를 감춘 채 팀 이름만 노출하려면 이 방식이 맞다.)
-- -------------------------------------------------------------
create or replace view public.reservations_public as
  select r.id,
         r.room_id,
         r.team_id,
         t.name as team_name,
         r.starts_at,
         r.ends_at,
         r.memo,
         r.created_at
    from reservations r
    join teams t on t.id = r.team_id
   where r.canceled_at is null;

grant select on public.reservations_public to anon, authenticated;

-- -------------------------------------------------------------
-- Realtime : 다른 사람이 잡은 예약이 내 화면에 즉시 반영되도록 한다.
-- 이미 추가되어 있으면 에러가 나므로 방어적으로 처리한다.
-- -------------------------------------------------------------
do $$
begin
  alter publication supabase_realtime add table reservations;
exception
  when duplicate_object then null;
  when undefined_object then null;   -- publication 이 없는 셀프호스팅 환경
end;
$$;
