#!/bin/bash
# Tests finalize_request_room_payment on a throwaway local Postgres. Never connects to the live database.
# Usage: request-room-finalization.sh <schema-only dump of the live public schema>
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DUMP=$1
export PATH=/opt/homebrew/opt/postgresql@17/bin:$PATH LC_ALL=C
D=$(mktemp -d /tmp/rrtest.XXXXXX)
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

PASS=0; FAIL=0
check() { if [ "$2" = "$3" ]; then PASS=$((PASS+1)); echo "ok    $1"; else FAIL=$((FAIL+1)); echo "FAIL  $1: expected [$3], got [$2]"; fi; }
A=00000000-0000-0000-0000-00000000000a; B=00000000-0000-0000-0000-00000000000b
S=00000000-0000-0000-0000-0000000000a1; GONE=00000000-0000-0000-0000-0000000000ff
# call <payment> [gross] [fee] [currency] [session] [creator] [lead]
call() { echo "select finalize_request_room_payment('$1','${5:-$S}','${6:-$A}','Song','Fan',${2:-1000},${3:-150},'${4:-USD}',15,'card',${7:-null});"; }
# credits | credited amount | revenue rows | requests | leads
state() { q -c "select (select count(*)||'|'||coalesce(sum(amount),0) from wallet_transactions where reference_id='$1')||'|'||(select count(*) from platform_revenue where stripe_payment_intent_id='$1')||'|'||(select count(*) from request_room_requests where payment_intent_id='$1' and creator_id='$A')"; }
fails() { if q -c "$(call "$@")" >/dev/null 2>"$D/err"; then echo succeeded; else echo refused; fi; }
before() { q -c "select pg_get_constraintdef(oid) from pg_constraint where conname='platform_revenue_charge_type_check'; select indexdef from pg_indexes where tablename in ('request_room_requests','platform_revenue') order by 1; select count(*) from pg_proc where proname='finalize_request_room_payment'"; }

q -c "set session_replication_role=replica;
  insert into auth.users(id) values ('$A'),('$B');
  insert into profiles(id,username,display_name) values ('$A','a','A'),('$B','b','B');
  insert into request_room_sessions(id,creator_id) values ('$S','$A');"

ORIGINAL=$(before)
check "before: live rules refuse a request_room revenue row" "$(q -c "select insert_platform_revenue('request_room',1000,150,15,850,'pi_old')" >/dev/null 2>&1 && echo saved || echo refused)" refused

M=$ROOT/supabase/migrations/20261220150000_atomic_request_room_finalization.sql
R=$ROOT/scripts/rollback-atomic-request-room-finalization.sql
q -f "$M" && q -f "$R" 2>/dev/null
check "rollback restores the original rules exactly" "$(before)" "$ORIGINAL"
q -f "$M"; q -f "$M" 2>/dev/null
check "applying twice is harmless" "$?" 0

q -c "$(call pi_seq)$(call pi_seq)" >/dev/null
check "same payment twice in sequence" "$(state pi_seq)" "1|8.50|1|1"

for i in $(seq 20); do q -c "$(call pi_conc)" >/dev/null 2>>"$D/conc.err" & P="${P:-} $!"; done; wait $P
check "same payment 20 times at once" "$(state pi_conc)" "1|8.50|1|1"
check "none of the 20 calls errored" "$(cat "$D/conc.err")" ""

(q -c "begin; $(call pi_wait) select pg_sleep(1); commit;" >/dev/null) & W=$!; sleep 0.4
check "second call waits for an unfinished first call" "$(q -c "$(call pi_wait)" | grep -o '"already_credited": [a-z]*')" '"already_credited": true'
wait $W; check "and adds nothing" "$(state pi_wait)" "1|8.50|1|1"
(q -c "begin; $(call pi_abort) select pg_sleep(1); rollback;" >/dev/null) & W=$!; sleep 0.4
q -c "$(call pi_abort)" >/dev/null; wait $W
check "first call rolled back, waiting call credits once" "$(state pi_abort)" "1|8.50|1|1"

P=; for i in $(seq 10); do q -c "$(call pi_many_$i)" >/dev/null & P="$P $!"; done; wait $P
check "10 different payments at once: session totals lose nothing" "$(q -c "select total_tips_collected||'|'||total_requests_received from request_room_sessions where id='$S'")" "140.00|14"
check "wallet balance equals the sum of its credits" "$(q -c "select balance=(select sum(amount) from wallet_transactions where user_id='$A') from user_wallets where user_id='$A'")" t

# Break each step in turn: nothing may be left behind, and a retry must credit once.
for T in wallet_transactions user_wallets platform_revenue request_room_requests request_room_sessions request_room_leads; do
  OP=insert; case $T in user_wallets|request_room_sessions) OP=update;; esac
  BAL=$(q -c "select balance from user_wallets where user_id='$A'")
  q -c "create function boom() returns trigger language plpgsql as \$\$begin raise exception 'boom'; end\$\$; create trigger boom before $OP on $T for each row execute function boom();"
  check "failure writing $T is reported" "$(fails pi_$T 1000 150 USD "$S" "$A" "'fan@example.test'")" refused
  check "failure writing $T leaves nothing" "$(state pi_$T)|$(q -c "select balance from user_wallets where user_id='$A'")" "0|0|0|0|$BAL"
  q -c "drop function boom cascade" 2>/dev/null
  q -c "$(call pi_$T 1000 150 USD "$S" "$A" "'fan@example.test'")" >/dev/null
  check "retry after $T failure credits once" "$(state pi_$T)" "1|8.50|1|1"
done

TOTALS=$(q -c "select total_tips_collected from request_room_sessions where id='$S'")
q -c "insert into request_room_requests(session_id,creator_id,song_request,tip_amount,payment_intent_id) values ('$S','$A','Song',10,'pi_half')" -c "$(call pi_half)" >/dev/null
check "old half-finished payment (request saved, no credit) is credited" "$(state pi_half)" "1|8.50|1|1"
check "without counting it in the totals again" "$(q -c "select total_tips_collected from request_room_sessions where id='$S'")" "$TOTALS"
q -c "select add_wallet_transaction('$A','tip_received',8.5,'x','pi_rev',null,'USD','pi_rev')" -c "$(call pi_rev)" >/dev/null
check "credit saved but the rest missing: completed, no second credit" "$(state pi_rev)" "1|8.50|1|1"

check "replay with a different amount is refused" "$(fails pi_seq 2000 300)" refused
check "replay with a different currency is refused" "$(fails pi_seq 1000 150 GBP)" refused
check "replay for a different creator is refused" "$(fails pi_seq 1000 150 USD "$S" "$B")" refused
check "replay for another creator with a deleted session is refused" "$(fails pi_seq 1000 150 USD "$GONE" "$B")" refused
check "and the first credit is unchanged" "$(state pi_seq)" "1|8.50|1|1"
check "zero amount is refused" "$(fails pi_zero 0 0)" refused
check "negative amount is refused" "$(fails pi_neg -100 0)" refused
check "fee larger than the payment is refused" "$(fails pi_fee 100 100)" refused
check "refused payments leave nothing" "$(state pi_zero)$(state pi_neg)$(state pi_fee)" "0|0|0|00|0|0|00|0|0|0"

q -c "$(call pi_gone 1000 150 USD "$GONE")" >/dev/null
check "session deleted mid-payment: creator is still paid" "$(state pi_gone)" "1|8.50|1|0"
q -c "insert into request_room_requests(session_id,creator_id,song_request,tip_amount,payment_intent_id) values ('$S','$B','x',1,'pi_squat')" -c "$(call pi_squat)" >/dev/null
check "another creator claiming the payment id cannot block it" "$(state pi_squat)" "1|8.50|1|1"

# A refund entry like the one content sales write, then the webhook again.
q -c "select add_wallet_transaction('$A','refund',-8.5,'Refund','ch_1',null,'USD','pi_seq')" -c "$(call pi_seq)" >/dev/null
check "webhook repeated after a refund does not credit again" "$(state pi_seq)" "1|8.50|1|1"

for ROLE in anon authenticated service_role; do
  check "only the server may call the function ($ROLE)" "$(q -c "select has_function_privilege('$ROLE',oid,'execute') from pg_proc where proname='finalize_request_room_payment'")" "$([ $ROLE = service_role ] && echo t || echo f)"
done
q -f "$R" 2>/dev/null
check "rollback with real rows keeps every revenue row" "$?|$(q -c "select count(*)>0 from platform_revenue where charge_type='request_room'")" "0|t"

echo "passed $PASS, failed $FAIL"; [ $FAIL = 0 ]
