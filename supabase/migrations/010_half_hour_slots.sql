-- -------------------------------------------------------------
-- 010 — 30분 단위 예약 + 최대 5시간
--
-- 왜
--   밴드 댓글 예약을 보면 19:30 시작처럼 30분 단위가 꽤 있고, 17-22 처럼
--   5시간짜리도 있다. 정시만 받으면 사람들이 "그냥 댓글로" 돌아간다.
--
-- 바뀌는 것
--   * slot_aligned: 정시 → 0분/30분 (초·밀리초는 여전히 0 이어야 한다)
--   * settings.max_duration_hours 를 최소 5 로 (이미 더 크면 그대로)
--
-- 안전성
--   * 기존 예약은 전부 정시라 새 제약도 그대로 통과한다. (정시 ⊂ 30분 단위)
--   * 겹침 판정(no_overlap)은 분 단위로 이미 정확하다. 손대지 않는다.
--   * 운영 시간(within_open_hours)도 그대로 맞다. 09:00 시작, 24:00 종료까지.
--
-- 배포 순서
--   이 파일을 먼저 적용해도 옛 화면은 정시만 보내므로 문제없다.
--   반대로 새 화면을 먼저 배포하면 30분 예약이 slot_aligned 로 거절된다.
--   → 010 적용 후 코드 배포.
-- -------------------------------------------------------------

alter table reservations drop constraint if exists slot_aligned;

alter table reservations
  add constraint slot_aligned check (
    extract(minute from (starts_at at time zone 'Asia/Seoul')) in (0, 30)
    and extract(second from (starts_at at time zone 'Asia/Seoul')) = 0
    and extract(minute from (ends_at   at time zone 'Asia/Seoul')) in (0, 30)
    and extract(second from (ends_at   at time zone 'Asia/Seoul')) = 0
  );

-- 5시간 미만일 때만 올린다. 운영 DB 는 이미 6시간으로 쓰고 있었고(실제 5시간 넘는 예약도 있음),
-- 그걸 5로 낮추면 그 예약을 수정할 때 DURATION_LIMIT 에 걸린다. (2026-12-04 적용 시 확인)
update settings set max_duration_hours = greatest(max_duration_hours, 5) where id = 1;
