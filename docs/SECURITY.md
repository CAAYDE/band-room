# 보안 정리

이 앱이 무엇을 지키고 무엇은 일부러 지키지 않는지, 변경할 때 무엇을 확인하는지 적는다.
변경할 때마다 아래 **변경 체크리스트**를 돌리고, 결과를 맨 아래 **점검 기록**에 추가한다 (최신이 위).

---

## 1. 위협 모델

**지키는 것**
- 예약 데이터의 무결성: 겹침, 지난 시간, 운영 시간 밖, 너무 긴 예약은 DB가 거절한다.
- 외부인 차단: 공용 비밀번호를 모르는 사람은 화면도, 서버 액션도 쓸 수 없다.
- Supabase 키: 브라우저에 절대 나가지 않는다.

**일부러 지키지 않는 것 (받아들인 위험)**
- **개인 인증이 없다.** 비밀번호를 아는 동아리원은 누구나 아무 예약이나 만들고, 바꾸고, 취소할 수 있다.
  예전 팀 PIN은 사람들이 쓰지 않아서 걷어냈다 (CHANGELOG 007).
- **예약자·취소자 이름은 자기가 적는 값이다.** 남의 이름을 적을 수 있다. 막는 장치가 아니라
  "누가 했는지 남겨서 대화로 풀게" 하는 기록이다 (011의 `booked_by`, `canceled_by`).
- **브라우저의 "내 예약" 표시는 localStorage 기준이다.** 권한이 아니라 화면 편의다.

이 모델이 바뀌는 신호: 외부 사람이 비밀번호를 알게 됐다, 장난 취소가 반복된다.
그때는 비밀번호를 바꾸고 (`SITE_PASSWORD` 교체 → 기존 쿠키 전부 무효), 필요하면 개인 인증을 검토한다.

## 2. 통제 장치

| 영역 | 장치 | 위치 |
|---|---|---|
| 진입 | 공용 비밀번호 게이트. 쿠키 `br_gate = 발급시각.HMAC`, 180일 만료, 미래 시각 5분 넘으면 거절 | `middleware.ts`, `lib/gate.ts` |
| 진입 | 공개 경로는 정확히 4개만: `/login`, `/api/health`, `/favicon.ico`, `/robots.txt` | `middleware.ts` |
| 로그인 | 실패 10회/15분이면 잠금 (DB에 해시 키로 기록) | `008`, `app/login/actions.ts` |
| 서버 액션 | 미들웨어와 별개로 모든 RPC 호출 전에 쿠키를 다시 확인 (`callRpc` → `passedGate`) | `app/actions.ts` |
| 서버 액션 | 입력 검증: 30분 정렬·운영 시간, 이름 길이, 색은 팔레트 키만 | `app/actions.ts` |
| DB 접근 | Supabase는 서버에서만, secret key로. 파일에 `server-only` | `lib/supabase.ts` |
| DB 권한 | anon·authenticated 권한 전부 회수, 새 함수도 기본 권한 없음 | `009` |
| DB 권한 | RLS 정책 0개 → anon·authenticated는 GRANT가 다시 생겨도 행을 못 본다. 뷰 `reservations_public`은 `security_invoker` | `012` |
| DB 함수 | `security definer` + `search_path` 고정, 입력 재검증 (이름·예약자 20자, 메모 100자, 색 팔레트) | `003`~`011` |
| DB 제약 | 겹침 `no_overlap`, `slot_aligned`(0/30분), `within_open_hours`, 지난 시간 트리거, 길이(`booked_by_len`, `canceled_by_len`, `memo_len`, `team_name_len`) | `001`, `008`, `010`, `011`, `012` |
| 브라우저 | CSP: 스크립트는 nonce + `strict-dynamic`, `connect-src 'self'`, `frame-ancestors 'none'` | `middleware.ts` |
| 브라우저 | HSTS, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy, Permissions-Policy | `next.config.ts` |
| 개발용 | `/api/tzcheck`는 운영에서 404 (그리고 게이트 뒤) | `app/api/tzcheck/route.ts` |
| 비밀값 | `.env.local`은 커밋하지 않는다. 값은 Vercel 환경변수에만 | `.gitignore` |

## 3. 알고 있는 항목 (받아들임)

| 항목 | 판단 |
|---|---|
| CSP `style-src 'unsafe-inline'` | 팀 색·블록 위치를 인라인 style로 그린다. 스크립트는 nonce로 막혀 있어 영향이 작다. |
| 어드바이저 INFO: `login_failures`, `pin_attempts`, `teams`에 RLS 정책 없음 (012 적용 후 `rooms`, `settings`, `reservations`도 → 6건) | 의도다. 정책이 없으면 anon/authenticated는 아무것도 못 한다. 서버(service_role)만 쓴다. |
| Preview 배포에는 `SUPABASE_SECRET_KEY`가 없다 (anon 키만) | 009 이후 Preview 는 DB 를 읽지 못한다. 운영 데이터가 Preview 로 새지 않으니 그대로 둔다. Preview 에서 확인이 필요해지면 그때 별도 키를 검토한다. |
| 어드바이저 WARN: `btree_gist`가 public 스키마 | 겹침 제약이 의존한다. 옮기면 제약을 다시 만들어야 해서 이득보다 위험이 크다. anon 권한이 없어 노출면도 없다. |
| `p_pin` 받는 옛 함수들 | 의도적으로 남긴 호환 래퍼다. 실행 권한은 service_role만. |
| `/api/health` 공개 | keepalive용. `{"ok":true,"db":"reachable"}` 외에 아무것도 내보내지 않는다. |
| 예약자 이름이 비밀번호를 아는 사람 모두에게 보임 | 기존 댓글 예약도 이름이 공개였다. 20자 제한, 본인이 정한 표기. |

## 4. 변경 체크리스트

변경마다 해당하는 것을 확인하고, 5번 점검 기록에 결과를 남긴다.

**코드**
- [ ] 새 서버 액션·라우트가 게이트 쿠키를 확인하는가 (`callRpc` 경유 또는 `passedGate`)
- [ ] 공개 경로(`PUBLIC_PATHS`)가 늘어나지 않았는가. 늘었다면 이유를 적는다
- [ ] 폼 입력을 서버에서 다시 검증하는가 (클라이언트 검사만 믿지 않는다)
- [ ] `dangerouslySetInnerHTML`, `eval`, 외부 스크립트·외부 fetch가 새로 생기지 않았는가 (CSP와 함께 확인)
- [ ] Supabase 클라이언트·키가 클라이언트 컴포넌트로 새지 않는가
- [ ] 개발용 라우트는 운영에서 404인가

**DB**
- [ ] 새 함수: `security definer`면 `set search_path`, `revoke ... from public, anon, authenticated`, `grant ... to service_role`
- [ ] 새 테이블: RLS 켜기, anon 권한 없음, `using (true)` 같은 전체 공개 정책 만들지 않기
- [ ] 뷰를 만들거나 `create or replace view`로 다시 정의할 때: `with (security_invoker = true)` (빠뜨리면 옵션이 초기화된다)
- [ ] 함수 안에서 입력을 다시 검증하는가 (길이, 형식)
- [ ] 적용 후 `has_function_privilege('anon', ...)`가 false인지 확인
- [ ] 적용 후 Supabase 보안 어드바이저에 새 항목이 없는가

**의존성·배포**
- [ ] `npm audit --omit=dev`
- [ ] 배포 후: `/` 비로그인 → `/login` 307, 보안 헤더, `/api/health`, Vercel 런타임 에러
- [ ] 비밀값을 출력·커밋하지 않았는가

## 5. 점검 기록

### 2026-12-16 — 점검 안내 자동 표시 (CHANGELOG 같은 날)

- 새 라우트·서버 액션·공개 경로·DB 변경·의존성 변경 없음. 안내는 게이트 뒤의 `/` 안에서만 뜬다 (비로그인은 그대로 `/login`).
- 안내는 고정 문구다. DB 오류 원문은 전처럼 서버 로그에만 남긴다.
- `dangerouslySetInnerHTML`·외부 스크립트·외부 요청 없음. 조회 5초 제한으로 장애 때 함수가 오래 매달리지 않는다.
- 배포 후 확인은 아직 하지 않았다.

### 2026-12-16 — Supabase PGRST303 재시도 (CHANGELOG 같은 날)

- 새 서버 액션·라우트·공개 경로·DB 변경 없음. `passedGate` 확인은 그대로 RPC 호출 앞에 있다.
- 재시도는 401 + PGRST303 일 때만, 최대 2번. 같은 Supabase 주소로 같은 요청을 보낼 뿐 새 외부 요청은 없다.
  게이트 없이 열린 `/api/health`·로그인도 거절이 이어질 때 요청이 최대 3배가 되지만 횟수가 고정돼 있다.
- 로그에는 오류 코드와 횟수만 남긴다 (키·주소·예약 내용 없음).
- 빌드 결과 `.next/static` 에 `SUPABASE_SECRET_KEY`·재시도 코드 없음 → 서버에만 있다.
- `npm audit --omit=dev` 0건. 배포 후 확인은 아직 하지 않았다.

### 2026-12-10 — 수정 후 시트 멈춤, 남의 예약 수정 시 "최근 팀" 기억 (CHANGELOG 같은 날)

- 바꾼 것: `app/loading.tsx` 삭제, `BookingSheet` 성공 처리에서 수정일 때 `rememberBooking`을 부르지 않음, `app/page.tsx` 주석. DB 변경 없음.
- 새 서버 액션·라우트·공개 경로 없음. 제출 경로는 그대로 `callRpc` → `passedGate` → RPC. 미들웨어·CSP 변경 없음.
- 폼 검증·`dangerouslySetInnerHTML`·`eval`·외부 스크립트/요청 변화 없음. Supabase 키는 여전히 서버에만 있다.
- "최근 팀"은 localStorage 표시용이고 권한이 아니다(1번 위협 모델). 이번 수정은 남의 팀이 "내 예약"으로 잘못 보여
  "먼저 연락해 조율" 안내가 사라지던 표시 문제를 없앤다. 누구나 수정·취소할 수 있다는 점은 그대로다(받아들인 위험).
- `loading.tsx` 삭제는 렌더링 동작만 바꾼다. 게이트 밖으로 나가는 데이터는 없다 (페이지는 그대로 게이트 뒤 `force-dynamic`).
- 확인: 로컬 E2E 35/35 — 앱의 DB 요청은 전부 `service_role`, 새 RPC만 사용, 4xx/5xx·콘솔 오류 없음. 운영 DB·운영 사이트는 건드리지 않았다.
- 디버깅 중 `node_modules/next`(라우터·react-dom)에 임시 로그를 넣었다. 백업본으로 되돌린 뒤 `.next`를 지우고 다시 빌드해 로그 흔적이 없는 것을 확인했다.
- `npm audit --omit=dev`는 의존성을 바꾸지 않아 생략.

### 2026-12-10 — 외부 체크리스트로 전체 점검 (코드 변경 없음)

운영 `band-room-six.vercel.app`(배포 `dpl_5RTTCDFfwVrzRXw9QaJkBftvWcrk`)과 Supabase 운영 DB에서 직접 확인했다.
체크리스트는 "개인 로그인 + 팀 소속" 모델을 전제로 하지만, 이 앱은 공용 비밀번호 게이트라 2번의 일부 항목은 1번 위협 모델의 "받아들인 위험"에 해당한다.

**1. 비로그인 접근** — 통과
- 쿠키 없이 `/` → `307 /login?from=%2F`.
- `/?week=2026-12-07` + `RSC: 1`(+ `_rsc`, prefetch 헤더) → 307, 본문 15바이트, 예약 데이터 없음.
- 가짜 `Next-Action` POST → 307 (미들웨어가 먼저 막음. 액션 안에서도 `passedGate` 재확인).
- 우회 시도: `/loginX`·`/index`·`/%2F`·`/api/tzcheck` → 307, `/login/`·`/api/health/` → 308(슬래시 정리) 후 정확 일치 경로로만, 위조 쿠키 → 307.
- matcher `/((?!_next/static/).*)`는 `_rsc` 요청과 모든 페이지를 덮는다.
- 참고: `/_next/image`는 Vercel이 미들웨어 전에 처리한다(2번 표 "게이트 뒤"는 사실과 다름). 다만 원본을 게이트 뒤 경로로 주면 307이라
  페이지 데이터는 새지 않고, 공개 정적 파일(`/favicon.ico`)만 변환된다. 영향 없음으로 판단.
- 주의: `band-room.vercel.app`은 **이 프로젝트가 아니다**(다른 사람의 사이트). 공유할 때 주소를 헷갈리지 않는다.

**2. Server Action 인가**
- 생성·변경·취소 세 액션 모두 `callRpc` 맨 앞에서 `passedGate()`로 쿠키를 다시 검증한다. — 통과
- "세션 사용자의 팀 == 예약의 team_id" 검증 — 해당 없음. 개인/팀 인증이 없어서 비밀번호를 아는 사람은 누구나 수정·취소할 수 있다(받아들인 위험, 1번).
- `team_id`는 클라이언트가 보내지 않는다. RPC가 `team_name`으로 찾거나 만든다. `booked_by`·`canceled_by`는 본인이 적는 이름이다(받아들인 위험, 1번). 길이는 서버·DB 양쪽에서 1~20자.

**3. Supabase 권한**
- 서버는 secret key(service_role)를 쓴다 → RLS를 우회하므로 앱 코드(게이트 + `passedGate`)와 RPC 안의 검증이 방어선이다. 브라우저에는 키가 없다.
- 모든 public 테이블 RLS 켜짐. anon·authenticated는 모든 테이블·뷰 SELECT 불가, 예약 RPC 8개 실행 불가 (모두 `security definer`).
- 보안 어드바이저: 0건은 아니다. INFO 3(`login_failures`·`pin_attempts`·`teams` 정책 없음), WARN 1(`btree_gist` public) — 모두 3번 표의 기존 항목, 새 항목 없음.

**4. 입력 검증** — 통과
- 겹침: `no_overlap` exclusion constraint (`canceled_at is null`인 것끼리).
- `valid_range`(ends > starts), `slot_aligned`(0/30분), `within_open_hours`, `max_duration_ceiling`(12h), 지난 시간은 트리거 `reservations_not_in_past`. 액션에서도 30분·운영시간·순서를 먼저 본다.
- 메모 100자·팀 이름 20자는 RPC 안에서 검사한다(쓰기 경로는 RPC뿐). 컬럼 CHECK 제약은 없다 — 아래 "개선 후보".

**5. 응답 최소화**
- `select('*')` 없음. `reservations_public`에서 컬럼을 명시한다(`lib/data.ts` `FULL_COLUMNS`).
- `booked_by`는 화면에 쓰인다(예약자 표시, "먼저 연락" 안내) → 유지.
- `team_id`·`created_at`은 화면이 읽지 않는데 응답에 실린다. 의미 없는 UUID·시각이라 위험은 낮다 — 아래 "개선 후보".

**개선 후보 → 같은 날 반영** (CHANGELOG 2026-12-10)
- 예약 조회에서 `team_id`, `created_at`을 뺐다. 화면으로 가는 예약 행은 `id, room_id, team_name, starts_at, ends_at, memo, team_color, booked_by`뿐이다.
- `012_length_constraints.sql` (후속 리뷰 반영, 로컬 검증 완료 · 운영 미적용)
  - 길이·공백 제약 4개: `memo_len`(≤100), `team_name_len`·`booked_by_len`·`canceled_by_len`(앞뒤 공백 없음 + 1~20자).
    `" "` 같은 공백 이름이 1자로 통과하던 것을 막는다. `char_length`라 한글은 1글자로 센다.
  - 뷰 `reservations_public`: `security_invoker = true`, anon·authenticated 권한 재회수.
    조회 결과 지금 뷰는 소유자 postgres 권한으로 돌고(옵션 없음), anon·authenticated SELECT 는 이미 없었다.
  - 002의 `using (true)` 읽기 정책 3개 삭제. anon 에 테이블 권한이 없어 쓰이진 않았지만, GRANT 하나로 예약 전체가 열리는 상태였다.
  - 앱 영향 없음 확인: 운영은 `SUPABASE_SECRET_KEY` 사용(Vercel 환경변수 이름으로 확인, 값은 보지 않음),
    service_role·postgres 모두 BYPASSRLS, service_role 은 밑 테이블 SELECT 보유, FORCE RLS 없음, Realtime 발행 없음.
  - **적용 후 확인할 것**: 파일 끝 확인 쿼리(제약 4행, `security_invoker=true`, 정책 0개, anon SELECT false),
    사이트에서 시간표가 보이는지, 보안 어드바이저는 INFO "정책 없음" 6건 + 기존 WARN 1건 외에 새 항목이 없는지.
- 비로그인 RSC 재확인 (12-10 KST): `/?week=2026-12-07&_rsc=…`에 `RSC: 1` 단독 / `+Next-Router-Prefetch` / `+Next-Router-State-Tree`
  세 가지 모두 `307 /login`, 본문 15바이트, `booked_by`·`team_name`·`starts_at` 0건.
- 수정·취소 흐름: 로컬 스택(001~012 적용)에서 E2E로 확인했다. 내 예약·남의 예약 수정·취소, 새 예약 모두 화면과 DB가 일치 (CHANGELOG 2026-12-10).
  이때 앱의 DB 요청은 전부 `service_role`이었고, 012 적용 상태에서도 시간표가 정상이었다.
- 012 로컬 검증: `run_all.sh` 85/85, 012 없는 DB 대조 실험에서 012 항목 16개 실패(= 테스트가 실제로 012를 잡는다).
  "GRANT 재부여" 실험: 012 전 anon 이 예약 12건을 봄 → 012 후 0건. PostgREST 직접 호출은 토큰 없음·anon 401, authenticated 403 (42501).
- 남의 예약을 수정하면 그 팀이 내 기기의 "최근 팀"에 들어가 "(내 예약)"으로 보인다. 표시만의 문제이고 권한과 무관하다 (권한은 원래 없다 — 1번 위협 모델).
- `npm audit --omit=dev`는 의존성을 바꾸지 않아 생략. 새 `dangerouslySetInnerHTML`·외부 요청 없음.

### 2026-12-05 — 오픈 전 예약 버튼 열기

- 새 서버 액션·라우트·공개 경로·DB 변경 없음. 제출 경로는 그대로 `callRpc` → `passedGate` → RPC다.
- 오픈 판정은 계속 DB의 `booking_open_at` + `now()`가 한다. 화면 쪽 판정은 서버 요청을 줄이는 용도일 뿐 권한이 아니다.
  브라우저 시계를 바꿔도 서버가 거절하는 것을 E2E로 확인했다.
- 버튼이 늘 켜져 있으니 오픈 직전에 요청이 늘 수 있다. 3초보다 많이 남았으면 화면에서 막고, 전송 중에는 버튼이 잠긴다 (`pending`).
  서버 쪽 요청 수 제한은 따로 없다 (전과 같음). 게이트 비밀번호 뒤라 받아들인다.
- `npm audit --omit=dev`: 취약점 0.

### 2026-12-05 — 팀 이름 추천을 기기별로만

- 새 서버 액션·라우트·공개 경로·DB 변경 없음.
- 질의 1개를 없앴다 (최근 60일 `team_name`). 다른 사람의 팀 이름이 추천으로 나가지 않는다.
  - `teams` 표 전체(이름·색)는 색 조회용으로 여전히 페이지 데이터에 실린다. 비밀번호 뒤 화면이고, 시간표에도 팀 이름이 보이므로 받아들인다.
- 추천은 localStorage의 최근 팀 이름만 쓴다. 비밀값 없음, 표시용.

### 2026-12-04 — 빈 칸 30분 분할, 팀 이름 추천 필터

- 새 서버 액션·라우트·공개 경로 없음. DB 변경 없음.
- 새 질의 1개: `reservations_public`에서 최근 60일 `team_name`만 읽는다.
  - 서버(`lib/data.ts`)에서 secret key로 읽고, 게이트 뒤 페이지에서만 쓴다. 결과는 팀 이름 목록으로만 화면에 간다.
  - 노출 범위는 오히려 줄었다: 예전엔 `teams` 표 전체 이름이 추천에 나갔다. 다만 `teams` 전체는 색 조회용으로 여전히 페이지 데이터에 실린다.
- 새 `dangerouslySetInnerHTML`·외부 요청 없음. 인라인 style 추가는 CSP `style-src` 범위 안이다.
- `npm audit --omit=dev`: 취약점 0.
- 로컬 E2E용 게이트 비밀번호는 매번 새로 만든 임시 값을 쓴다 (운영 비밀번호 사용 안 함).

### 2026-12-04 — 사용성 개선 (010, 011, 커밋 `74df24c`)

**코드**
- 세 서버 액션 모두 `callRpc` 맨 앞의 `passedGate()`를 거친다. 새 RPC(7인자 `create_reservation`, `cancel_reservation_as`)와 폴백 호출도 같은 경로다.
- 새 입력: `startMin`/`endMin`은 30분 정렬·09:00~24:00을 서버에서 검사, 예약자·취소자는 필수 + 20자.
- 새 공개 경로 없음. `dangerouslySetInnerHTML` 없음. 브라우저 쪽 새 외부 요청 없음.
- `localStorage`에는 이름(예약자, 최근 팀 5개)만 둔다. 비밀값 없음.
- 새 UI는 인라인 style을 더 쓴다. CSP `style-src 'unsafe-inline'`라 동작하고, 스크립트 정책은 그대로다.

**DB (운영 적용 후 확인)**
- 새 함수 2개: `security definer`, `search_path` 고정, anon·authenticated 실행 불가, service_role 가능.
- `reservations_public` 뷰의 새 컬럼 `booked_by`: anon·authenticated 조회 불가.
- `booked_by`/`canceled_by`에 길이 제약(1~20) + 함수 안 검사(`INVALID_BOOKER`).
- 7인자 함수에 기본값을 두지 않아 오버로드 모호성이 없다 (PostgREST 이름 해석 5/5).
- 보안 어드바이저: 새 항목 없음 (3번 표의 기존 항목만).

**의존성·배포**
- `npm audit --omit=dev`: 취약점 0.
- 배포 `dpl_BYd4fHCJt1JRoQt9Eh5PFYr6v5wB` READY. 운영 확인:
  - `/` 비로그인 → `307 /login?from=%2F`
  - CSP(nonce + strict-dynamic), HSTS, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy, Permissions-Policy 모두 있음
  - `/api/tzcheck` 비로그인 → 307 (게이트). 코드에서 운영이면 404
  - `/api/health` → `{"ok":true,"db":"reachable"}`
  - Vercel 런타임 에러: 새 배포에서 0건

**지켜볼 것**
- 12-03 이전 배포에서 `PGRST303 JWT issued at future` 1건 (`loadWeek`). Vercel과 Supabase 사이 시계 차이로 보인다.
  한 번뿐이었고 이번 변경과 무관하다. 반복되면 원인을 본다.
- 12-02 `/api/health`의 `ENOTFOUND` 묶음은 Supabase 프로젝트가 잠들었다 깨어난 시기의 것이다.
