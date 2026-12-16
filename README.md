# 합주실 예약

<img width="1917" height="861" alt="image" src="https://github.com/user-attachments/assets/335e8bc1-9299-4f79-80d4-85dbc37bfd92" />


동아리 합주실 주간 예약 웹앱. 밴드앱 댓글 수기 작성을 대체한다.

- Next.js 15 (App Router) + TypeScript + Tailwind v4
- Supabase (Postgres, 무료 티어) / Vercel (Hobby)
- 개인 계정 없음 — 사이트 공용 비밀번호 하나로 외부인만 막는다 (팀 PIN은 006에서 제거)
- 전 구간 `Asia/Seoul` 고정

구현 지시서는 [`docs/spec.md`](docs/spec.md)에 있다.
그 뒤로 무엇을 왜 바꿨는지는 [`docs/CHANGELOG.md`](docs/CHANGELOG.md)에 정리되어 있다.
보안 모델과 변경마다 돌리는 체크리스트는 [`docs/SECURITY.md`](docs/SECURITY.md)에 있다.

---

## 이 앱의 핵심 한 가지

**시간 겹침은 앱이 아니라 DB가 막는다.**

`reservations` 테이블의 `no_overlap` EXCLUDE 제약이 같은 방·같은 시간대의 예약을 물리적으로
불가능하게 만든다. "빈 시간인지 조회한 뒤 insert" 하는 코드는 이 저장소 어디에도 없다 —
16시 오픈 동시 접속에서 그 방식은 반드시 race condition을 일으키기 때문이다.
앱이 하는 일은 DB가 던진 `23P01`을 잡아 한국어로 옮기는 것뿐이다.

12개 세션이 같은 슬롯에 동시에 제출해도 정확히 1건만 성공하는 것을 실제로 확인했다
(`supabase/tests/run.sh`).

## 왜 RPC가 오류를 raise 하지 않는가

`supabase/migrations/003_functions.sql`의 RPC들은 업무 오류를 `raise exception` 하지 않고
`{"ok": false, "code": ...}` 를 **반환**한다.

PostgREST는 RPC 호출 하나를 트랜잭션 하나로 감싼다. 함수가 `raise`로 끝나면 그 트랜잭션이
통째로 롤백되고, 방금 증가시킨 `pin_attempts.fail_count`까지 함께 사라진다.
즉 `raise exception 'INVALID_PIN'` 방식으로는 PIN 시도 제한이 영원히 5회에 도달하지 못한다.
잠금이 조용히 무력화되는 것이다.

팀 PIN은 006에서 없앴지만 이 계약은 그대로 둔다. 실패를 반환값으로 돌려주면 화면이 오류 종류별로
문구를 고를 수 있고, 같은 트랜잭션 안에서 남겨야 할 기록이 생겨도 롤백으로 사라지지 않는다.

---

## 설치

```bash
npm install
cp .env.local.example .env.local   # 값을 채운다
npm run dev
```

`.env.local`(로컬)과 Vercel 환경변수(운영)에 필요한 값:

```
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SECRET_KEY=sb_secret_...     # Supabase → Project Settings → API Keys → Secret keys
SITE_PASSWORD=...                     # 부원 공용 비밀번호. 길고 예측하기 어렵게.
```

> **Supabase 는 서버에서만 부른다.** 브라우저에는 Supabase 주소도 키도 내려가지 않는다
> (`lib/supabase.ts` 는 `server-only` 라 클라이언트 컴포넌트가 import 하면 빌드가 실패한다).
> 그래서 `NEXT_PUBLIC_` 이름을 쓰지 않는다. 이 접두어가 붙은 값은 클라이언트 코드가
> 읽는 순간 번들에 그대로 박힌다.
>
> 예전 이름(`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`)도 서버에서
> 읽기는 하지만 호환용이다. secret 키로 옮긴 뒤 009 를 실행하면 anon 키로는 DB 에 아무것도 할 수 없다.

### 보안 조치 적용 순서 (008 / 009)

1. `008_security_hardening.sql` 실행 — 지금 운영을 깨지 않는다. 언제 실행해도 된다.
2. Vercel 에 `SUPABASE_URL`, `SUPABASE_SECRET_KEY` 추가 → 재배포 → 사이트 동작 확인
3. `009_close_anon.sql` 실행 — anon 키의 모든 권한 회수
4. Supabase → API Keys 에서 **legacy anon / service_role 키 비활성화** (예전 번들로 퍼진 키를 무효화)
5. Vercel 에서 `NEXT_PUBLIC_SUPABASE_*` 환경변수 삭제

## DB 설정

Supabase SQL Editor에서 순서대로 실행한다.

| 순서 | 파일 | 내용 |
|---|---|---|
| 1 | `supabase/migrations/001_schema.sql` | 확장·테이블·제약·인덱스 |
| 2 | `supabase/migrations/002_rls.sql` | RLS, `reservations_public` 뷰, Realtime (009 에서 해제) |
| 3 | `supabase/migrations/003_functions.sql` | RPC 3종 + 권한 |
| … | `004` ~ `009` | 각 파일 머리말과 [CHANGELOG](docs/CHANGELOG.md) 참고 |
| 10 | `supabase/migrations/010_half_hour_slots.sql` | 30분 단위 예약, 최대 5시간 |
| 11 | `supabase/migrations/011_booker_names.sql` | 예약자·취소자 이름, 7인자 `create_reservation`, `cancel_reservation_as` |

**010·011은 코드 배포 전에 적용한다.** 순서가 바뀌어도 사이트가 멈추지는 않는다
(30분 예약만 거절되고, 예약자 이름 없이 옛 함수로 저장된다). 하지만 기능이 반쯤만 동작한다.
두 파일 모두 여러 번 실행해도 안전하다.

### 예약 기간과 자동 오픈 (007)

매달 **1~15일**, **16일~말일**을 한 기간으로 받는다. 각 기간은 시작일 **전날 17:00(KST)** 에
자동으로 열리고, 아직 열리지 않은 기간의 날짜는 예약할 수도 옮길 수도 없다.
(예: 10/1~10/15 → 9/30 17:00, 10/16~10/31 → 10/15 17:00) 운영자가 따로 켤 필요가 없다.
오픈 시각을 바꾸려면 `booking_open_at()`(SQL)과 `bookingOpensAt()`(`lib/time.ts`)을 함께 고친다.
팀당 예약 횟수 제한은 없다. `settings.booking_opens_at` 은 더 이상 쓰지 않는다.

운영 중 조정이 필요한 값은 `settings` 한 행에 있다.

```sql
-- 합주실 추가 — 스키마 변경 없이 방이 늘어난다
insert into rooms (name, sort_order) values ('제2합주실', 1);
```

## 검증

```bash
bash supabase/tests/run.sh          # 스펙 체크리스트 58종 (001~003)
bash supabase/tests/run_all.sh      # 001~011 을 운영 순서대로 적용 + 010/011 검증 46종
node --experimental-strip-types --test lib/slots.test.ts   # 30분 슬롯·길이·대안 계산 18종
TZ=UTC npm run dev                  # 그리고 /api/tzcheck 를 연다 (KST 계산 24종)
```

`run.sh`는 일회용 Postgres 컨테이너를 띄운다. **이 스크립트만 Docker를 필요로 한다** —
앱 자체는 Docker 없이 동작하며, 프로젝트 폴더 밖의 파일에 의존하지 않는다.
`/api/tzcheck`는 개발 환경에서만 열린다.

`TZ=UTC`로 띄우는 이유는 Vercel 서버가 UTC이기 때문이다. 주 경계와 "지난 시간대" 판정이
서버 로컬 시각에 흔들리지 않는지 확인한다.

## 배포

1. GitHub 저장소 → Vercel 임포트
2. 환경변수 등록 (위 "설치" 참고)
3. 저장소 변수 `APP_URL`에 배포된 주소를 넣는다
   (Settings → Secrets and variables → Actions → **Variables**)

`.github/workflows/keepalive.yml`이 하루 두 번 `/api/health`를 찌른다.
Supabase 무료 프로젝트는 최근 7일간 DB 활동이 적으면 일시정지된다(문서 기준 "보통 하루 몇 번의 요청").
3일에 한 번으로는 부족해서 실제로 여러 번 멈췄다. `/`를 찌르면 캐시가 대신 응답해
DB까지 요청이 닿지 않으므로 **DB를 실제로 조회하는 엔드포인트**를 대상으로 삼았고
워크플로가 응답 본문의 `"db":"reachable"`까지 확인한다.

> GitHub Actions의 `schedule` 크론은 저장소가 60일간 무활동이면 자동 비활성화된다.
> 알림 메일이 오면 `workflow_dispatch`로 한 번 수동 실행해 되살린다.

## 의도적으로 하지 않은 것

소규모 신뢰 집단이라는 전제 위에서 다음은 다루지 않는다.

- 팀 이름 선점 방지 / 오타로 생긴 유령 팀 병합
- 부원 간 권한 구분 — 비밀번호를 통과한 사람은 누구의 예약이든 수정·취소할 수 있다.
  오터치는 팀 이름과 시간을 보여주는 확인 문구로 막는다
- 기기별 세션 회수 — 쿠키는 서버에 세션이 없는 서명 토큰이다. 모두를 내보내려면 `SITE_PASSWORD`를 바꾼다

## 구조

```
app/
  page.tsx              주간 시간표 (서버 컴포넌트, force-dynamic)
  actions.ts            Server Action → RPC 호출 + 오류 매핑
  api/health/route.ts   keepalive 대상 (DB를 실제로 조회)
  api/tzcheck/route.ts  KST 계산 회귀 테스트 (개발 전용)
components/
  Timetable.tsx         그리드, 슬롯/블록 배치, 주·방 이동
  BookingSheet.tsx      바텀시트(모바일) / 모달(PC) — 생성·상세·수정·취소
  LiveRefresher.tsx     서버에서 시간표 다시 받기 (평소 30초, 예약 오픈 직후 5초)
  Maintenance.tsx       시간표를 못 불러올 때 대신 뜨는 점검 안내
lib/
  time.ts               Asia/Seoul 고정 날짜 계산 (여기 밖에서 Date 로컬 메서드 금지)
  slots.ts              하루 안의 30분 슬롯 계산 — 빈 칸, 길이 칩, 겹침 대안 (순수 함수, 테스트 있음)
  me.ts                 이 브라우저의 예약자 이름·최근 팀 이름 (localStorage), 개인연습 이름 규칙
  supabase.ts           서버 전용 Supabase 클라이언트 + 타입
  retry.ts              Supabase 가 PGRST303 으로 거절한 요청만 다시 보내는 fetch
  data.ts               주간 조회
  errors.ts             RPC code → 한국어 문구
supabase/
  migrations/           001 → … → 011
  tests/                체크리스트 + 일회용 컨테이너 러너
docs/
  spec.md               최초 구현 지시서 (rev.2)
  CHANGELOG.md          개발 기록 — 무엇을 왜 바꿨는지
  usability-worklog.md  2026-12 사용성 개선의 시행착오 기록
  SECURITY.md           위협 모델, 통제 장치, 변경 체크리스트, 점검 기록
```
