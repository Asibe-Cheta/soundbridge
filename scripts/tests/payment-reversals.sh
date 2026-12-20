#!/bin/bash
# Tests refunds and disputes on a throwaway local Postgres. Never connects to the live database.
# Usage: payment-reversals.sh <schema-only dump of the live public schema>
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DUMP=$1
export PATH=/opt/homebrew/opt/postgresql@17/bin:$PATH LC_ALL=C
D=$(mktemp -d /tmp/revtest.XXXXXX)
trap 'pg_ctl -D "$D/data" -m immediate stop >/dev/null 2>&1; rm -rf "$D"' EXIT
initdb -D "$D/data" -U postgres -A trust >/dev/null
pg_ctl -D "$D/data" -o "-k $D -c listen_addresses='' -c fsync=off" -l "$D/log" -w start >/dev/null
export PGHOST=$D PGUSER=postgres PGDATABASE=postgres
q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }

q <<'SQL'
create role anon; create role authenticated; create role service_role bypassrls; create role supabase_admin;
create schema auth; create schema extensions; create schema net;
create extension pgcrypto schema extensions; create extension "uuid-ossp" schema extensions;
create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb,
  created_at timestamptz, last_sign_in_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;
create function auth.role() returns text language sql stable as $$select null::text$$;
create function auth.jwt() returns jsonb language sql stable as $$select null::jsonb$$;
SQL
# Extensions that only exist on Supabase make a few unrelated objects fail to load; that is expected.
(echo "set check_function_bodies=off;"; grep -vE "^(SET transaction_timeout|ALTER DEFAULT|CREATE SCHEMA public)" "$DUMP") | psql -X -q >/dev/null 2>"$D/load.err"

M=$ROOT/supabase/migrations/20261221100000_payment_reversals.sql
R=$ROOT/scripts/rollback-payment-reversals.sql
shape() { q -c "select string_agg(x, '|' order by x) from (select tgname x from pg_trigger where not tgisinternal union all select proname from pg_proc where pronamespace='public'::regnamespace union all select relname from pg_class where relnamespace='public'::regnamespace) s"; }
B=$(shape)
q -f "$M" && q -f "$R" 2>/dev/null
[ "$(shape)" = "$B" ] && echo "ok    rollback restores the original structure" || { echo "FAIL  rollback"; exit 1; }
q -f "$M" || exit 1
cd "$ROOT/apps/web" && REVERSALS_TEST_DB=$D node --import tsx --test --test-reporter=spec src/lib/__tests__/db/payment-reversals.db.test.ts
CODE=$?
q -f "$R" 2>/dev/null && [ "$(q -c "select count(*) > 0 from pg_class where relname like 'payment_reversals_kept_%' and relkind='r'")" = t ] \
  && echo "ok    rollback with real rows keeps the record" || { echo "FAIL  rollback with rows"; CODE=1; }
exit $CODE
