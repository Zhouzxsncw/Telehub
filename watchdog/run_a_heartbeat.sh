#!/usr/bin/env bash
set -euo pipefail
URL="${A_HEARTBEAT_URL:-http://10.151.46.187:5561/heartbeat}"
exec python3 "$(dirname "$0")/a_heartbeat_sender.py" --url "$URL" --interval-ms 50
