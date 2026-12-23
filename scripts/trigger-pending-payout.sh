#!/usr/bin/env bash
# Trigger a pending payout. With PAYOUT_REQUEST_ID: use it. Without: GET pending_requests and pick the 40.44 one (or first).
# Requires: ADMIN_JWT, API_BASE_URL. Optional: PAYOUT_REQUEST_ID.
set -e
if [[ -z "$ADMIN_JWT" || -z "$API_BASE_URL" ]]; then
  echo "Usage: ADMIN_JWT=... API_BASE_URL=... [PAYOUT_REQUEST_ID=...] $0"
  echo "Example: ADMIN_JWT=eyJ... API_BASE_URL=https://app.example.com $0"
  exit 1
fi
BASE="${API_BASE_URL%/}"

# SB-5: when admin codes are switched on (ADMIN_MFA_ENFORCED), the API refuses a token that has not
# entered an authenticator code, and payouts also need a code from the last 10 minutes.
check_code_required() {
  case "$1" in
    *mfa_enrolment_required*)
      echo ""
      echo "STOPPED: this admin account has no authenticator app set up, and admin codes are switched on."
      echo "Nothing was sent. Add an authenticator on the website (Admin > Security) first."
      exit 2 ;;
    *mfa_step_up_required*)
      echo ""
      echo "STOPPED: a fresh admin code is required (one from the last 10 minutes). Nothing was sent."
      echo "Easiest: send this payout from the website (Admin > Payouts), which asks for the code."
      echo "Or: on the website, enter a code when asked, then copy a new ADMIN_JWT and run this again within 10 minutes."
      exit 2 ;;
    *mfa_required*)
      echo ""
      echo "STOPPED: admin codes are switched on and this ADMIN_JWT has not entered one. Nothing was sent."
      echo "Sign in on the website, enter your authenticator code when asked, then copy the new ADMIN_JWT and run this again."
      exit 2 ;;
  esac
}

if [[ -z "$PAYOUT_REQUEST_ID" ]]; then
  echo "Listing pending payout requests..."
  RESP=$(curl -s "${BASE}/api/admin/payouts?pending_requests=1" -H "Authorization: Bearer $ADMIN_JWT")
  check_code_required "$RESP"
  if ! command -v jq &>/dev/null; then
    echo "No jq — set PAYOUT_REQUEST_ID manually. Response: $RESP"
    exit 1
  fi
  # API returns { success, payout_requests: [...] } for ?pending_requests=1
  PAYOUT_REQUEST_ID=$(echo "$RESP" | jq -r '(.payout_requests // [])[] | select((.amount | tonumber) == 40.44) | .id' 2>/dev/null | head -1)
  if [[ -z "$PAYOUT_REQUEST_ID" || "$PAYOUT_REQUEST_ID" == "null" ]]; then
    PAYOUT_REQUEST_ID=$(echo "$RESP" | jq -r '(.payout_requests // [])[0].id // empty' 2>/dev/null)
  fi
  if [[ -z "$PAYOUT_REQUEST_ID" ]]; then
    echo "No pending payout request found."
    echo "$RESP" | jq . 2>/dev/null || echo "$RESP"
    exit 1
  fi
  echo "Using payout_request_id=$PAYOUT_REQUEST_ID"
fi

echo "POST ${BASE}/api/admin/payouts"
POST_RESP=$(curl -s -X POST "${BASE}/api/admin/payouts" \
  -H "Authorization: Bearer $ADMIN_JWT" \
  -H "Content-Type: application/json" \
  -d "{\"payout_request_id\": \"$PAYOUT_REQUEST_ID\"}")
check_code_required "$POST_RESP"
echo "$POST_RESP" | (jq . 2>/dev/null || cat)
echo ""
