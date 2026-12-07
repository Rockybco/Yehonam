#!/usr/bin/env bash
# Local PostgreSQL migration and function tests. Needs a local postgres server
# and a role that can create databases (psql must work without a password).
# It never touches Supabase. Usage: bash tests/db/run.sh
set -u
cd "$(dirname "$0")/../.."
MIG=supabase/migrations
T=tests/db
fail=0
psqlq() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }
strip() { tr -d '\r' < "$1"; }

run_db() { # name, then migration files
  local db=$1; shift
  dropdb --if-exists "$db" >/dev/null 2>&1; createdb "$db" || { echo "cannot create $db"; exit 2; }
  psqlq -d "$db" -f $T/supabase-stub.sql >/dev/null 2>&1 || { echo "stub failed"; exit 2; }
}

echo "== A. fresh database: apply 0001..latest in order"
run_db yh_fresh
for f in $MIG/*.sql; do
  strip "$f" | psqlq -d yh_fresh >/dev/null 2>/tmp/mig_err || { echo "FAIL applying $f"; cat /tmp/mig_err; fail=1; }
done
echo "== B. re-apply every migration (idempotency)"
for f in $MIG/*.sql; do
  strip "$f" | psqlq -d yh_fresh >/dev/null 2>/tmp/mig_err || { echo "FAIL re-applying $f"; cat /tmp/mig_err; fail=1; }
done
echo "== C. function and RLS assertions"
psqlq -d yh_fresh -f $T/helpers.sql >/dev/null
out=$(psql -X -q -d yh_fresh -v ON_ERROR_STOP=1 -f $T/assertions.sql 2>&1); echo "$out" | grep -E "PASS|FAIL|ERROR|RESULT"
echo "$out" | grep -q "RESULT passed=.* failed=0" || fail=1

echo "== D. upgrade path: original schema (0001-0008) with data, then 0009+"
run_db yh_upgrade
for f in $MIG/000[1-8]_*.sql; do strip "$f" | psqlq -d yh_upgrade >/dev/null 2>&1 || { echo "FAIL $f"; fail=1; }; done
psqlq -d yh_upgrade -c "
 insert into public.categories(name) values ('Haircare'),('Hair Care'),('Body & Soul!'),('###');
 insert into public.categories(name, created_at) values ('haircare', now() + interval '1 second');" >/dev/null
for f in $MIG/0009_*.sql $MIG/001*.sql; do strip "$f" | psqlq -d yh_upgrade >/dev/null 2>/tmp/mig_err || { echo "FAIL upgrade $f"; cat /tmp/mig_err; fail=1; }; done
slugs=$(psql -X -At -d yh_upgrade -c "select string_agg(slug, ',' order by slug) from public.categories")
echo "backfilled slugs: $slugs"
[ "$slugs" = "body-soul,category,hair-care,haircare,haircare-2" ] && echo "PASS backfill produced unique valid slugs" || { echo "FAIL unexpected slugs"; fail=1; }

echo "== E. concurrency"
psqlq -d yh_fresh -c "
 select public._line('prod_RACE','price_r',1) is not null;
 select * from public.create_product_metadata('prod_RACE','Race Item','cccccccc-cccc-4ccc-8ccc-cccccccccccc',1,0,false,false,null,9,'11111111-1111-4111-8111-111111111111');" >/dev/null
# two different orders both buy the last unit at the same moment
for i in 1 2; do
  psql -X -q -d yh_fresh -c "select public.record_verified_order('{\"id\":\"cs_test_race$i\",\"amount_total\":1000}'::jsonb, jsonb_build_array(public._line('prod_RACE','price_r',1)))" >/dev/null 2>&1 &
done; wait
r=$(psql -X -At -d yh_fresh -c "select (select stock from public.product_metadata where stripe_product_id='prod_RACE')||'|'||(select coalesce(sum(inventory_shortfall),0) from public.order_lines where order_id like 'cs_test_race%')||'|'||(select count(*) from public.orders where id like 'cs_test_race%')")
[ "$r" = "0|1|2" ] && echo "PASS two buyers of the last unit: stock 0, one shortfall unit, both orders stored" || { echo "FAIL race result=$r"; fail=1; }
# the same order delivered twice at the same moment
psqlq -d yh_fresh -c "select * from public.create_product_metadata('prod_DUP','Dup Item','cccccccc-cccc-4ccc-8ccc-cccccccccccc',5,0,false,false,null,10,'11111111-1111-4111-8111-111111111111');" >/dev/null
for i in 1 2 3; do
  psql -X -q -d yh_fresh -c "select public.record_verified_order('{\"id\":\"cs_test_dupe\",\"amount_total\":1000}'::jsonb, jsonb_build_array(public._line('prod_DUP','price_d',2)))" >/dev/null 2>&1 &
done; wait
r=$(psql -X -At -d yh_fresh -c "select (select stock from public.product_metadata where stripe_product_id='prod_DUP')||'|'||(select count(*) from public.orders where id='cs_test_dupe')||'|'||(select count(*) from public.inventory_movements where order_id='cs_test_dupe')")
[ "$r" = "3|1|1" ] && echo "PASS same webhook delivered 3x concurrently: one order, one deduction" || { echo "FAIL dupe result=$r"; fail=1; }

for d in yh_fresh yh_upgrade; do dropdb --if-exists $d >/dev/null 2>&1; done
[ $fail -eq 0 ] && echo "DB TESTS: ALL PASSED" || echo "DB TESTS: FAILURES"
exit $fail
