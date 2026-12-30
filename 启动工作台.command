#!/bin/bash
cd "$(dirname "$0")"
export DASHBOARD_OPEN=1
export DASHBOARD_PORT="${DASHBOARD_PORT:-18765}"
if command -v python3 >/dev/null 2>&1; then
  exec python3 server.py
else
  echo "未找到 python3，请先安装 Python 3.9 或更高版本: https://www.python.org/downloads/"
  read -r -p "按回车键退出..."
fi
