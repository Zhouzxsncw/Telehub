#!/usr/bin/env bash
set -euo pipefail
URL="${A_HEARTBEAT_URL:-http://192.168.50.248:5561/heartbeat}"
INTERVAL_MS="${A_HEARTBEAT_INTERVAL_MS:-20}"
TIMEOUT_MS="${A_HEARTBEAT_TIMEOUT_MS:-80}"
exec python3 "$(dirname "$0")/a_heartbeat_sender.py" --url "$URL" --interval-ms "$INTERVAL_MS" --timeout-ms "$TIMEOUT_MS"
