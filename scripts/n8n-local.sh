#!/bin/sh
set -eu

project_root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$project_root"

: "${SCISPOT_N8N_BIN:=n8n}"
: "${N8N_USER_FOLDER:=${project_root}/.local/n8n}"
: "${N8N_PORT:=5679}"
: "${SCISPOT_HUBSPOT_BASE_URL:=https://api.hubapi.com}"
: "${SCISPOT_ENABLE_TEST_FAULTS:=0}"
: "${SCISPOT_HUBSPOT_TOKEN:=}"
: "${SCISPOT_HUBSPOT_PIPELINE_ID:=}"
: "${SCISPOT_HUBSPOT_BOOKED_STAGE_ID:=}"
: "${SCISPOT_SLACK_WEBHOOK_URL:=}"
: "${SCISPOT_MODEL_URL:=}"
: "${SCISPOT_MODEL_API_KEY:=}"
: "${SCISPOT_MODEL_NAME:=}"
: "${SCISPOT_WEBHOOK_TOKEN:?Set SCISPOT_WEBHOOK_TOKEN}"
export N8N_USER_FOLDER N8N_PORT
export N8N_RUNNERS_BROKER_PORT="${N8N_RUNNERS_BROKER_PORT:-5680}"
export N8N_CONCURRENCY_PRODUCTION_LIMIT="${N8N_CONCURRENCY_PRODUCTION_LIMIT:-1}"
export SCISPOT_WEBHOOK_TOKEN SCISPOT_HUBSPOT_BASE_URL SCISPOT_ENABLE_TEST_FAULTS
export SCISPOT_HUBSPOT_TOKEN SCISPOT_HUBSPOT_PIPELINE_ID SCISPOT_HUBSPOT_BOOKED_STAGE_ID
export SCISPOT_SLACK_WEBHOOK_URL SCISPOT_MODEL_URL SCISPOT_MODEL_API_KEY SCISPOT_MODEL_NAME
export N8N_HOST=127.0.0.1 N8N_LISTEN_ADDRESS=127.0.0.1 N8N_PROTOCOL=http
export N8N_SECURE_COOKIE=false N8N_BLOCK_ENV_ACCESS_IN_NODE=false
export N8N_DIAGNOSTICS_ENABLED=false N8N_VERSION_NOTIFICATIONS_ENABLED=false
export N8N_TEMPLATES_ENABLED=false N8N_COMMUNITY_PACKAGES_ENABLED=false
export N8N_PERSONALIZATION_ENABLED=false
export N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=true

case "${1:-}" in
  setup)
    for workflow in errors intake crm-health lead-attribution; do
      "$SCISPOT_N8N_BIN" import:workflow --input="workflows/${workflow}.json"
    done
    for workflow_id in ScispotErrors01 ScispotBooking1 ScispotHealth01 ScispotAttrib01; do
      "$SCISPOT_N8N_BIN" publish:workflow --id="$workflow_id"
    done
    ;;
  start)
    : "${SCISPOT_HUBSPOT_TOKEN:?Set SCISPOT_HUBSPOT_TOKEN}"
    : "${SCISPOT_HUBSPOT_PIPELINE_ID:?Set SCISPOT_HUBSPOT_PIPELINE_ID}"
    : "${SCISPOT_HUBSPOT_BOOKED_STAGE_ID:?Set SCISPOT_HUBSPOT_BOOKED_STAGE_ID}"
    case "$SCISPOT_HUBSPOT_BASE_URL" in
      https://api.hubapi.com|https://api.hubapi.com/)
        : "${SCISPOT_HUBSPOT_TEST_PORTAL_ID:?Set SCISPOT_HUBSPOT_TEST_PORTAL_ID}"
        export SCISPOT_HUBSPOT_TEST_PORTAL_ID
        node scripts/hubspot.mjs doctor
        ;;
      http://127.0.0.1:*) ;;
      *)
        printf '%s\n' "Use the official HubSpot API or a loopback provider fixture." >&2
        exit 2
        ;;
    esac
    exec "$SCISPOT_N8N_BIN" start
    ;;
  *)
    printf '%s\n' "Usage: sh scripts/n8n-local.sh setup|start" >&2
    exit 2
    ;;
esac
