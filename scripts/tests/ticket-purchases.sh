#!/bin/bash
# Tests ticket purchases on a throwaway local Postgres. Never connects to the live database.
# Usage: ticket-purchases.sh <schema-only dump of the live public schema>
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DUMP=$1
export PATH=/opt/homebrew/opt/postgresql@17/bin:$PATH LC_ALL=C
D=$(mktemp -d /tmp/tktest.XXXXXX)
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

A=00000000-0000-0000-0000-00000000000a; B=00000000-0000-0000-0000-00000000000b; E=00000000-0000-0000-0000-0000000000e1
q -c "set session_replication_role=replica; insert into auth.users(id) values('$A'),('$B'); insert into profiles(id,username,display_name) values('$A','org','Org'),('$B','fan','Fan');
  insert into events(id,creator_id,title,event_date,location,category) values('$E','$A','Show',now()+interval '9 days','Accra',(enum_range(null::event_category))[1]);"
ticket() { echo "insert into purchased_event_tickets(event_id,user_id,ticket_code,amount_paid,currency,payment_intent_id,platform_fee_amount,organizer_amount) values('$E','$B','$1',10,'$2','$3',1.5,8.5);"; }
try() { q -c "begin; $1 rollback;" >/dev/null 2>&1 && echo accepted || echo refused; }
CODE=0
check() { [ "$2" = "$3" ] && echo "ok    $1" || { echo "FAIL  $1: expected $3, got $2"; CODE=1; }; }
check "before: two tickets on one payment" "$(try "$(ticket T1 GBP pi)$(ticket T2 GBP pi)")" refused
check "before: GHS ticket" "$(try "$(ticket T1 GHS pi)")" refused

M=$ROOT/supabase/migrations/20261222100000_ticket_purchases.sql
R=$ROOT/scripts/rollback-ticket-purchases.sql
shape() { q -c "select string_agg(conname||pg_get_constraintdef(oid),'|' order by conname) from pg_constraint where conrelid='purchased_event_tickets'::regclass; select string_agg(attname,',' order by attnum) from pg_attribute where attrelid='purchased_event_tickets'::regclass and attnum>0 and not attisdropped; select count(*) from pg_proc where proname='finalize_ticket_purchase'"; }
# The currency rule is written differently but means the same, so compare with that difference removed.
same() { shape | sed -E "s/purchased_event_tickets_currency_checkCHECK[^|]*//"; }
B4=$(same)
q -f "$M" && q -f "$R" 2>/dev/null
check "rollback restores the structure" "$(same)" "$B4"
check "rollback refuses GHS again" "$(try "$(ticket T1 GHS pi)")" refused
q -f "$M" || exit 1
check "the code that is live today still works: one ticket" "$(try "$(ticket T1 GBP pi)")" accepted
check "a user cannot add a ticket without paying" "$(try "set local role authenticated; $(ticket T1 GBP pi)")" refused
check "a user cannot call the new function" "$(q -c "select has_function_privilege('authenticated',oid,'execute') or has_function_privilege('anon',oid,'execute') from pg_proc where proname='finalize_ticket_purchase'")" f
cd "$ROOT/apps/web" && TICKETS_TEST_DB=$D node --import tsx --test --test-reporter=spec src/lib/__tests__/db/ticket-purchases.db.test.ts || CODE=1
N=$(q -c "select count(*) from purchased_event_tickets")
q -f "$R" 2>/dev/null; check "rollback after real sales keeps every paid ticket" "$(q -c "select count(*) from purchased_event_tickets")" "$N"
exit $CODE
