# 합주실 예약

동아리 합주실 주간 예약 웹앱. 밴드앱 댓글 수기 작성을 대체한다.

- Next.js 15 (App Router) + TypeScript + Tailwind v4
- Supabase (Postgres, 무료 티어) / Vercel (Hobby)
- 로그인 없음 — 팀 이름 + 4자리 PIN
- 전 구간 `Asia/Seoul` 고정

구현 지시서는 [`docs/spec.md`](docs/spec.md)에 있다.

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

---

## 설치

```bash
npm install
cp .env.local.example .env.local   # 값을 채운다
npm run dev
```

`.env.local`에 필요한 값은 두 개뿐이다.

```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
```

> **service role 키는 두지 않는다.** 모든 쓰기가 anon 키 + `security definer` RPC로만
> 이뤄지므로 필요한 경로가 없다. 두지 않는 것이 가장 확실한 유출 방지다.

## DB 설정

Supabase SQL Editor에서 순서대로 실행한다.

| 순서 | 파일 | 내용 |
|---|---|---|
| 1 | `supabase/migrations/001_schema.sql` | 확장·테이블·제약·인덱스 |
| 2 | `supabase/migrations/002_rls.sql` | RLS, `reservations_public` 뷰, Realtime |
| 3 | `supabase/migrations/003_functions.sql` | RPC 3종 + 권한 |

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
bash supabase/tests/run.sh          # 스펙 체크리스트 58종
TZ=UTC npm run dev                  # 그리고 /api/tzcheck 를 연다 (KST 계산 19종)
```

`run.sh`는 일회용 Postgres 컨테이너를 띄운다. **이 스크립트만 Docker를 필요로 한다** —
앱 자체는 Docker 없이 동작하며, 프로젝트 폴더 밖의 파일에 의존하지 않는다.
`/api/tzcheck`는 개발 환경에서만 열린다.

`TZ=UTC`로 띄우는 이유는 Vercel 서버가 UTC이기 때문이다. 주 경계와 "지난 시간대" 판정이
서버 로컬 시각에 흔들리지 않는지 확인한다.

## 배포

1. GitHub 저장소 → Vercel 임포트
2. 환경변수 2개 등록
3. 저장소 변수 `APP_URL`에 배포된 주소를 넣는다
   (Settings → Secrets and variables → Actions → **Variables**)

`.github/workflows/keepalive.yml`이 3일마다 `/api/health`를 찌른다.
Supabase 무료 프로젝트는 7일 무요청이면 일시정지되는데, `/`를 찌르면 캐시가 대신 응답해
DB까지 요청이 닿지 않으므로 **DB를 실제로 조회하는 엔드포인트**를 대상으로 삼았고
워크플로가 응답 본문의 `"db":"reachable"`까지 확인한다.

> GitHub Actions의 `schedule` 크론은 저장소가 60일간 무활동이면 자동 비활성화된다.
> 알림 메일이 오면 `workflow_dispatch`로 한 번 수동 실행해 되살린다.

## 의도적으로 하지 않은 것

소규모 신뢰 집단이라는 전제 위에서 다음은 다루지 않는다.

- 팀 이름 선점 방지 / 오타로 생긴 유령 팀 병합
- PIN 잠금을 이용한 방해(남의 팀 이름으로 일부러 5회 틀려 10분간 잠그기)
- PIN 분실 자동 복구 — 운영자가 Supabase 콘솔에서 `teams.pin_hash`를 직접 갱신한다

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
  RealtimeRefresher.tsx Realtime 구독 + 60초 폴링 폴백
lib/
  time.ts               Asia/Seoul 고정 날짜 계산 (여기 밖에서 Date 로컬 메서드 금지)
  supabase.ts           anon 클라이언트 + 타입
  data.ts               주간 조회
  errors.ts             RPC code → 한국어 문구
supabase/
  migrations/           001 → 002 → 003
  tests/                체크리스트 + 일회용 컨테이너 러너
```
