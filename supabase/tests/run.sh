#!/usr/bin/env bash
# 스펙의 검증 체크리스트를 일회용 Postgres 컨테이너에서 돌린다.
#
# 이 스크립트만 Docker 를 필요로 한다. 앱 자체는 Docker 없이 동작하며,
# 프로젝트 폴더 밖의 파일에 의존하지 않는다.
#
#   bash supabase/tests/run.sh
#
# 끝나면 컨테이너를 지운다. postgres:16 이미지는 남긴다(--rm-image 로 함께 삭제).
set -euo pipefail
export MSYS_NO_PATHCONV=1

NAME=bandroom-test
DIR="$(cd "$(dirname "$0")" && pwd)"
MIG="$DIR/.."

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

cleanup
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=test -e POSTGRES_DB=bandroom postgres:16 >/dev/null
for _ in $(seq 1 60); do
  docker exec "$NAME" pg_isready -U postgres -d bandroom >/dev/null 2>&1 && break
done

copy() { docker cp "$1" "$NAME:/tmp/$(basename "$1")"; }
copy "$DIR/00_local_bootstrap.sql"
copy "$MIG/migrations/001_schema.sql"
copy "$MIG/migrations/002_rls.sql"
copy "$MIG/migrations/003_functions.sql"
copy "$DIR/99_local_grants.sql"
copy "$DIR/checklist.sql"

run() { docker exec "$NAME" psql -U postgres -d bandroom -v ON_ERROR_STOP=1 -q -f "/tmp/$1"; }
run 00_local_bootstrap.sql
run 001_schema.sql
run 002_rls.sql
run 003_functions.sql
run 99_local_grants.sql

docker exec "$NAME" psql -U postgres -d bandroom -q -f /tmp/checklist.sql 2>&1 \
  | grep -E 'PASS|FAIL|=====|ERROR' \
  | sed 's/^psql:[^ ]* //; s/^NOTICE:  //' \
  | tee /tmp/bandroom-result.txt

fails=$(grep -c '^FAIL' /tmp/bandroom-result.txt || true)
echo
echo "PASS=$(grep -c '^PASS' /tmp/bandroom-result.txt || true)  FAIL=$fails"
[ "$fails" = "0" ]

if [ "${1:-}" = "--rm-image" ]; then docker rmi postgres:16 >/dev/null 2>&1 || true; fi
