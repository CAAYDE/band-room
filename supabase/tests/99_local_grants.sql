-- Supabase 는 anon/authenticated 에 public 테이블 권한을 기본으로 부여하고
-- RLS 를 유일한 관문으로 삼는다. 그 환경을 그대로 재현해야 RLS 를 진짜로 검증할 수 있다.
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
