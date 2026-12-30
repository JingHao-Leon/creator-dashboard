#!/bin/bash
cd "$(dirname "$0")"
PORT=18765
if lsof -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
  open "http://127.0.0.1:$PORT"
  exit 0
fi
export DASHBOARD_OPEN=1
exec /usr/bin/python3 server.py
