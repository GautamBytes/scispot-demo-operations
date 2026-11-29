#!/bin/sh
set -eu

project_root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$project_root"

export SCISPOT_WEBHOOK_TOKEN=loopback-rehearsal-webhook
export SCISPOT_HUBSPOT_TOKEN=local-fixture-token
export SCISPOT_HUBSPOT_BASE_URL=http://127.0.0.1:8788
export SCISPOT_HUBSPOT_PIPELINE_ID=demo-operations
export SCISPOT_HUBSPOT_BOOKED_STAGE_ID=booked
export SCISPOT_N8N_WEBHOOK_URL=http://127.0.0.1:5679/webhook/scispot-demo-booking
export SCISPOT_SLACK_WEBHOOK_URL="$SCISPOT_HUBSPOT_BASE_URL/hooks/slack"
export SCISPOT_MODEL_URL="$SCISPOT_HUBSPOT_BASE_URL/v1/chat/completions"
export SCISPOT_MODEL_API_KEY=local-model-fixture
export SCISPOT_MODEL_NAME=local-model-fixture
if [ -n "${SCISPOT_REHEARSAL_MODEL_URL:-}" ]; then
  export SCISPOT_MODEL_URL="$SCISPOT_REHEARSAL_MODEL_URL"
  export SCISPOT_MODEL_NAME="${SCISPOT_REHEARSAL_MODEL_NAME:?Set SCISPOT_REHEARSAL_MODEL_NAME}"
  export SCISPOT_MODEL_API_KEY="${SCISPOT_REHEARSAL_MODEL_API_KEY:-local}"
fi
export SCISPOT_ENABLE_TEST_FAULTS=1
export SCISPOT_FORM_PORT=8787 SCISPOT_FORM_ORIGIN=http://127.0.0.1:8787
export N8N_PORT=5679 N8N_RUNNERS_BROKER_PORT=5680 SCISPOT_FIXTURE_PORT=8788
export N8N_USER_FOLDER="$project_root/.local/rehearsal/n8n"
mkdir -p "$project_root/.local/rehearsal"

fixture_pid=
n8n_pid=
form_pid=
cleanup() {
  if [ -n "$form_pid" ]; then kill "$form_pid" 2>/dev/null || true; fi
  if [ -n "$n8n_pid" ]; then kill "$n8n_pid" 2>/dev/null || true; fi
  if [ -n "$fixture_pid" ]; then kill "$fixture_pid" 2>/dev/null || true; fi
  if [ -n "$n8n_pid" ]; then wait "$n8n_pid" 2>/dev/null || true; fi
  if [ -n "$fixture_pid" ]; then wait "$fixture_pid" 2>/dev/null || true; fi
  if [ -n "$form_pid" ]; then wait "$form_pid" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

for url in "http://127.0.0.1:5679/healthz" "$SCISPOT_HUBSPOT_BASE_URL/__state" "$SCISPOT_FORM_ORIGIN/healthz"; do
  if curl --silent --max-time 1 "$url" >/dev/null; then
    printf 'A rehearsal port is already in use at %s. Stop the process before rehearsing.\n' "$url" >&2
    exit 1
  fi
done

sh scripts/n8n-local.sh setup
node fixtures/provider-server.mjs > .local/rehearsal/providers.log 2>&1 &
fixture_pid=$!
sh scripts/n8n-local.sh start > .local/rehearsal/n8n.log 2>&1 &
n8n_pid=$!
node web/server.mjs > .local/rehearsal/form.log 2>&1 &
form_pid=$!

for attempt in $(seq 1 45); do
  if curl --silent --fail http://127.0.0.1:5679/healthz/readiness >/dev/null &&
     curl --silent --fail "$SCISPOT_HUBSPOT_BASE_URL/__state" >/dev/null &&
     curl --silent --fail "$SCISPOT_FORM_ORIGIN/healthz" >/dev/null; then
    node scripts/verify-replay.mjs local
    exit
  fi
  if ! kill -0 "$n8n_pid" "$fixture_pid" "$form_pid" 2>/dev/null; then break; fi
  sleep 1
done

tail -n 35 .local/rehearsal/n8n.log .local/rehearsal/providers.log .local/rehearsal/form.log >&2
exit 1
