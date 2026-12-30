#!/usr/bin/env bash
cd "$(dirname "$0")"
export DASHBOARD_OPEN=1
export DASHBOARD_PORT="${DASHBOARD_PORT:-18765}"
if command -v python3 >/dev/null 2>&1; then
  exec python3 server.py
elif command -v python >/dev/null 2>&1; then
  exec python server.py
else
  echo "Python 3 not found. Please install Python 3.9+ from https://www.python.org/downloads/"
  exit 1
fi
