-- 010 적용 전 "운영 중인 DB" 상태를 흉내 낸다.
-- 테스트 DB 전용: 기간 오픈 판정을 항상 열린 것으로 바꾼다. (오픈 규칙은 007 의 검증 대상)
create or replace function public.booking_open_at(p_starts_at timestamptz)
returns timestamptz language sql stable as $$ select '-infinity'::timestamptz $$;

-- 옛 화면이 보내던 정시 예약 (6인자 RPC)
select public.create_reservation(p_team_name => '기존팀', p_room_id => null, p_starts_at => '2027-01-04 18:00+09', p_ends_at => '2027-01-04 21:00+09', p_memo => '기존 메모', p_color => 'rose');
-- p_pin 래퍼를 통한 예약
select public.create_reservation(p_team_name => '기존팀2', p_pin => '0000', p_room_id => null, p_starts_at => '2027-01-04 21:00+09', p_ends_at => '2027-01-04 23:00+09', p_memo => null, p_color => null);
