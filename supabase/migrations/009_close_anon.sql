-- -------------------------------------------------------------
-- 009 — anon 키로는 DB 에 아무것도 못 하게 닫는다
--
-- ★ 실행 순서를 지킬 것
--   1. Vercel 환경변수에 SUPABASE_SECRET_KEY 를 넣고 재배포한다.
--      (Supabase → Project Settings → API Keys → Secret keys)
--   2. 사이트에서 시간표가 보이고 예약이 되는지 확인한다.
--   3. 그다음에 이 파일을 실행한다.
--   순서를 바꾸면 서버가 아직 anon 키로 DB 를 부르는 상태라 사이트가 즉시 멈춘다.
--
-- 왜 필요한가
--   anon 키는 지금까지 브라우저 번들에 들어 있었다. 이번 배포로 더 이상 내려가지 않지만,
--   이미 가져간 사람은 계속 쓸 수 있다. anon 의 권한을 없애면 그 키로는 예약 조회·생성·
--   수정·취소를 전부 할 수 없고, 사이트 비밀번호를 통과한 서버만 DB 를 다룬다.
--   (가능하면 Supabase 에서 legacy anon 키 자체도 비활성화한다 — README 참고)
--
-- secret 키는 service_role 로 동작한다. 아래에서 service_role 권한을 명시해 둔다.
-- p_pin 호환 래퍼는 지우지 않는다. 권한만 서버 쪽으로 옮긴다.
-- -------------------------------------------------------------

-- 예약 RPC -----------------------------------------------------
revoke execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text) from public, anon, authenticated;
revoke execute on function
  public.update_reservation(uuid, timestamptz, timestamptz, text, text) from public, anon, authenticated;
revoke execute on function public.cancel_reservation(uuid) from public, anon, authenticated;

revoke execute on function
  public.create_reservation(text, text, uuid, timestamptz, timestamptz, text, text) from public, anon, authenticated;
revoke execute on function
  public.update_reservation(uuid, text, timestamptz, timestamptz, text, text) from public, anon, authenticated;
revoke execute on function public.cancel_reservation(uuid, text) from public, anon, authenticated;

grant execute on function
  public.create_reservation(text, uuid, timestamptz, timestamptz, text, text) to service_role;
grant execute on function
  public.update_reservation(uuid, timestamptz, timestamptz, text, text) to service_role;
grant execute on function public.cancel_reservation(uuid) to service_role;
grant execute on function
  public.create_reservation(text, text, uuid, timestamptz, timestamptz, text, text) to service_role;
grant execute on function
  public.update_reservation(uuid, text, timestamptz, timestamptz, text, text) to service_role;
grant execute on function public.cancel_reservation(uuid, text) to service_role;

-- 로그인 시도 제한 (008) ----------------------------------------
revoke execute on function public.login_blocked_for(text)    from anon;
revoke execute on function public.login_record_failure(text) from anon;
revoke execute on function public.login_clear_failures(text) from anon;

-- 조회 ---------------------------------------------------------
-- 브라우저가 Realtime 으로 직접 읽던 시절에는 anon select 가 필요했다. 이제는 서버만 읽는다.
revoke all on public.reservations, public.teams, public.rooms, public.settings,
              public.pin_attempts, public.login_failures, public.reservations_public
  from anon, authenticated;

grant select on public.reservations, public.teams, public.rooms, public.settings,
               public.reservations_public
  to service_role;

-- Realtime ----------------------------------------------------
-- 브라우저 구독을 없앴으므로 변경 내용을 내보낼 이유가 없다.
do $$
begin
  alter publication supabase_realtime drop table public.reservations;
exception
  when undefined_object then null;
  when others then
    if sqlerrm not like '%is not part of the publication%' then raise; end if;
end;
$$;

-- 앞으로 만들 것 ------------------------------------------------
-- Supabase 는 public 스키마에 새 테이블·함수가 생기면 anon/authenticated 권한을 자동으로 준다.
-- 008 에서 verify_team_pin 이 열려 있던 이유가 이것이다. 새로 만드는 것은 기본으로 닫는다.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated;
