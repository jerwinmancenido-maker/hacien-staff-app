#!/bin/bash
# pricelist-sweep-cron.sh — HACIEN ERP pricelist freshness sweep client.
# Built to: pricelist-plan-FINAL-settled-2026-12-12.md §5.3 (build item B6).
#
# A small curl+jq HTTPS client in the leads-monitor pattern. It calls the
# ERP's authenticated, admin-scoped sweep entry point
# (POST/GET /api/v1/pricelist/sweep, scope `pricelist:sweep`):
#
#   run       — the daily 06:00 PHT sweep. The sweep is idempotent, so a
#               re-run changes nothing extra (AT-W1).
#   watchdog  — the failure-safeguard check: GET the sweep status and
#               surface the state (OK / ALERT / ESCALATE). Run it at
#               06:30 PHT (alert if no successful run is logged) and at
#               08:00 PHT (the state escalates by the clock). The alert
#               surface is this script's JSONL log + its exit code +
#               its stdout line, read by the keep-working check pattern
#               (§5.3's alert channel, alongside the in-app banner).
#
# Schedule (host clock Asia/Manila, or put TZ=Asia/Manila in the crontab):
#   0  6 * * *  pricelist-sweep-cron.sh --mode live run
#   30 6 * * *  pricelist-sweep-cron.sh --mode live watchdog
#   0  8 * * *  pricelist-sweep-cron.sh --mode live watchdog
#
# The API key: created in the ERP (Settings → API Keys) by an admin
# with ONLY the `pricelist:sweep` scope — that dedicated scope is
# the admin grant for this entry point (every key acts as the ERP's
# API bot user; the sweep's API door accepts no other caller). The
# value reaches
# this script through the server env (HACIEN_SWEEP_API_KEY) or a
# mode-600 key file in the ops home — never in argv, ps, or any log
# (curl takes it from a -K config inside a run-private mode-700 dir).
# Key file: ${PRICELIST_SWEEP_KEY_FILE:-$OPS_HOME/pricelist-sweep-key.$MODE.txt}
# where OPS_HOME=${PRICELIST_SWEEP_HOME:-the script's own directory}.
# In deployment this script is copied to the ops home beside its key
# file and log, exactly like leads-monitor.sh; the copy in the repo is
# the source of record. Installing the LIVE crontab is a deploy-time
# act (per-release go); this script alone changes nothing.
#
# SWEEP_CLIENT_VERSION is stamped into every log record; bump it on
# EVERY edit.
SWEEP_CLIENT_VERSION="1.0.0"
set -u
export TZ=Asia/Manila

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OPS_HOME="${PRICELIST_SWEEP_HOME:-$SCRIPT_DIR}"
LIVE_BASE_PINNED="https://app.haciensolutions.com"
ORIG_ARGS=("$@")

emit_and_exit() { # $1=verdict $2=detail $3=exitcode
  jq -cn --arg v "$1" --arg d "$2" --arg ver "$SWEEP_CLIENT_VERSION" \
    '{type:"sweep_client_result", verdict:$v, detail:$d, version:$ver}'
  exit "$3"
}

# ---------- argument parsing ----------------------------------------------
MODE=""
BASE_URL=""
ACTION=""
while [ $# -gt 0 ]; do
  case "$1" in
    --mode)     MODE="${2:-}"; shift 2 ;;
    --base-url) BASE_URL="${2:-}"; shift 2 ;;
    run|watchdog)
      if [ -n "$ACTION" ]; then emit_and_exit "SWEEP_ENV_BROKEN" "two actions given: $ACTION and $1" 3; fi
      ACTION="$1"; shift ;;
    *) emit_and_exit "SWEEP_ENV_BROKEN" "unknown argument: $1" 3 ;;
  esac
done

# --mode has NO default: a run can never silently land in the wrong mode.
if [ "$MODE" != "live" ] && [ "$MODE" != "staging" ]; then
  emit_and_exit "SWEEP_ENV_BROKEN" "--mode live|staging is required (no default)" 3
fi
if [ -z "$ACTION" ]; then
  emit_and_exit "SWEEP_ENV_BROKEN" "an action is required: run | watchdog" 3
fi
if [ "$MODE" = "live" ]; then
  BASE_URL="$LIVE_BASE_PINNED"   # live pins the host and ignores --base-url
else
  # staging REQUIRES an explicit --base-url: there is no default staging URL.
  if [ -z "$BASE_URL" ]; then
    emit_and_exit "SWEEP_ENV_BROKEN" "staging mode requires an explicit --base-url" 3
  fi
fi
BASE_URL="${BASE_URL%/}"

LOG_FILE="$OPS_HOME/pricelist-sweep-log.$MODE.jsonl"
LOCK_FILE="$OPS_HOME/pricelist-sweep.$MODE.lock"
KEY_FILE="${PRICELIST_SWEEP_KEY_FILE:-$OPS_HOME/pricelist-sweep-key.$MODE.txt}"

# ---------- the key ---------------------------------------------------------
API_KEY="${HACIEN_SWEEP_API_KEY:-}"
if [ -z "$API_KEY" ]; then
  if [ -f "$KEY_FILE" ]; then
    API_KEY="$(tr -d "[:space:]" < "$KEY_FILE")"
  fi
fi
if [ -z "$API_KEY" ]; then
  emit_and_exit "SWEEP_ENV_BROKEN" "no API key: set HACIEN_SWEEP_API_KEY or place the key file at $KEY_FILE" 3
fi

# ---------- desk-side hard deadline -----------------------------------------
# A sweep over the full catalogue is DB work; 900s is a generous ceiling.
# The watchdog is a single read; 120s is plenty.
if [ -z "${PSWEEP_UNDER_DEADLINE:-}" ]; then
  export PSWEEP_UNDER_DEADLINE=1
  if [ "$ACTION" = "run" ]; then DEADLINE=900; else DEADLINE=120; fi
  exec timeout --signal=TERM --kill-after=10s "$DEADLINE" "$0" "${ORIG_ARGS[@]}"
fi

# ---------- per-mode flock for runs (watchdog is a read; it never locks) ----
if [ "$ACTION" = "run" ]; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    emit_and_exit "ALREADY_RUNNING" "another $MODE sweep run holds $LOCK_FILE" 4
  fi
fi

# ---------- run-private temp dir for the curl config -------------------------
RUN_TMP=""
cleanup_tmp() { [ -n "$RUN_TMP" ] && rm -rf "$RUN_TMP"; }
trap cleanup_tmp EXIT
trap 'exit 143' TERM
RUN_TMP="$(mktemp -d)"
chmod 700 "$RUN_TMP"
CURL_CFG="$RUN_TMP/curl.cfg"
{
  printf 'header = "Authorization: Bearer %s"\n' "$API_KEY"
  printf 'header = "Content-Type: application/json"\n'
} > "$CURL_CFG"
chmod 600 "$CURL_CFG"

now_iso() { date -Is; }
log_event() { printf '%s\n' "$1" >> "$LOG_FILE"; }

RESP_FILE="$RUN_TMP/response.json"
if [ "$ACTION" = "run" ]; then
  HTTP_CODE="$(curl -sS -o "$RESP_FILE" -w "%{http_code}" --max-time 880 \
    -K "$CURL_CFG" -X POST --data '{"trigger":"scheduled"}' \
    "$BASE_URL/api/v1/pricelist/sweep" 2>"$RUN_TMP/curl.err")" || {
    emit_and_exit "SWEEP_HTTP_ERROR" "curl failed: $(cat "$RUN_TMP/curl.err")" 5
  }
  if [ "$HTTP_CODE" != "200" ]; then
    emit_and_exit "SWEEP_HTTP_ERROR" "sweep run returned HTTP $HTTP_CODE: $(head -c 300 "$RESP_FILE")" 5
  fi
  REC="$(jq -c --arg at "$(now_iso)" --arg mode "$MODE" --arg ver "$SWEEP_CLIENT_VERSION" \
    '{type:"sweep_run", version:$ver, at:$at, mode:$mode,
      status:.data.run.status, alreadyRunning:.data.run.alreadyRunning,
      itemsChecked:.data.run.itemsChecked, itemsDemoted:.data.run.itemsDemoted,
      listsChecked:.data.run.listsChecked,
      alerts:(.data.run.alerts | length), errors:(.data.run.errors | length)}' "$RESP_FILE")" || {
    emit_and_exit "SWEEP_HTTP_ERROR" "unparseable sweep response" 5
  }
  log_event "$REC"
  printf '%s\n' "$REC"
  STATUS="$(jq -r '.data.run.status' "$RESP_FILE")"
  if [ "$STATUS" = "SUCCESS" ]; then exit 0; fi
  exit 5
else
  HTTP_CODE="$(curl -sS -o "$RESP_FILE" -w "%{http_code}" --max-time 100 \
    -K "$CURL_CFG" "$BASE_URL/api/v1/pricelist/sweep" 2>"$RUN_TMP/curl.err")" || {
    emit_and_exit "SWEEP_HTTP_ERROR" "curl failed: $(cat "$RUN_TMP/curl.err")" 5
  }
  if [ "$HTTP_CODE" != "200" ]; then
    emit_and_exit "SWEEP_HTTP_ERROR" "sweep status returned HTTP $HTTP_CODE: $(head -c 300 "$RESP_FILE")" 5
  fi
  REC="$(jq -c --arg at "$(now_iso)" --arg mode "$MODE" --arg ver "$SWEEP_CLIENT_VERSION" \
    '{type:"sweep_watchdog", version:$ver, at:$at, mode:$mode,
      state:.data.watchdog.state, label:.data.watchdog.label,
      lastSuccessfulRunAt:.data.lastSuccessfulRunAt, flaggedCount:.data.flaggedCount}' "$RESP_FILE")" || {
    emit_and_exit "SWEEP_HTTP_ERROR" "unparseable status response" 5
  }
  log_event "$REC"
  printf '%s\n' "$REC"
  STATE="$(jq -r '.data.watchdog.state' "$RESP_FILE")"
  case "$STATE" in
    OK)       exit 0 ;;
    ALERT)    printf 'SWEEP ALERT: no successful freshness sweep logged by 06:30 PHT — Sales Ops to run it by hand.\n'; exit 6 ;;
    ESCALATE) printf 'SWEEP ESCALATION: no successful freshness sweep by 08:00 PHT — escalates to Jerwin.\n'; exit 7 ;;
    *)        emit_and_exit "SWEEP_HTTP_ERROR" "unknown watchdog state: $STATE" 5 ;;
  esac
fi
