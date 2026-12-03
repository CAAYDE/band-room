#!/usr/bin/env bash
# 001 ~ 최신 마이그레이션을 실제 운영 순서대로 적용하고 010/011 검증을 돌린다.
#
#   bash supabase/tests/run_all.sh
#
# run.sh 는 스펙 원본(001~003)만 검증한다. 이 스크립트는
#   1) 001~009 적용
#   2) "기존 운영 데이터"에 해당하는 정시 예약을 넣고 (seed_before_010.sql)
#   3) 010, 011 을 그 위에 적용해 기존 데이터가 새 제약을 통과하는지 보고
#   4) checklist_usability.sql 을 돌린다.
set -euo pipefail
export MSYS_NO_PATHCONV=1

NAME=bandroom-test-all
DIR="$(cd "$(dirname "$0")" && pwd)"
MIG="$DIR/../migrations"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

cleanup
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=test -e POSTGRES_DB=bandroom postgres:16 >/dev/null
for _ in $(seq 1 60); do
  docker exec "$NAME" pg_isready -U postgres -d bandroom >/dev/null 2>&1 && break
  sleep 1
done
sleep 1

copy() { local src="$1"; command -v cygpath >/dev/null && src=$(cygpath -w "$1"); docker cp "$src" "$NAME:/tmp/$(basename "$1")" >/dev/null; }
run() { docker exec "$NAME" psql -U postgres -d bandroom -v ON_ERROR_STOP=1 -q -f "/tmp/$1"; }

copy "$DIR/00_local_bootstrap.sql"; run 00_local_bootstrap.sql
docker exec "$NAME" psql -U postgres -d bandroom -q -c \
  "do \$\$ begin if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if; end \$\$;"

for f in 001 002 003 004 005 006 007 008 009; do
  path=$(ls "$MIG"/${f}_*.sql); copy "$path"; run "$(basename "$path")"
  echo "applied $(basename "$path")"
done

copy "$DIR/seed_before_010.sql"; run seed_before_010.sql
echo "seeded pre-010 data"

for f in 010 011; do
  path=$(ls "$MIG"/${f}_*.sql); copy "$path"; run "$(basename "$path")"
  echo "applied $(basename "$path")"
done

# 같은 파일을 두 번 적용해도 깨지지 않는지 (SQL Editor 에서 실수로 다시 돌리는 경우)
for f in 010 011; do
  path=$(ls "$MIG"/${f}_*.sql); run "$(basename "$path")"
  echo "re-applied $(basename "$path")"
done

copy "$DIR/checklist_usability.sql"
docker exec "$NAME" psql -U postgres -d bandroom -q -f /tmp/checklist_usability.sql 2>&1 \
  | grep -E 'PASS|FAIL|=====|ERROR' \
  | sed 's/^psql:[^ ]* //; s/^NOTICE:  //' \
  | tee /tmp/bandroom-all-result.txt

fails=$(grep -cE '^(FAIL|ERROR)' /tmp/bandroom-all-result.txt || true)
echo
echo "PASS=$(grep -c '^PASS' /tmp/bandroom-all-result.txt || true)  FAIL=$fails"
[ "$fails" = "0" ]
