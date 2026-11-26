#!/usr/bin/env bash
# Launch the packaged server exactly the way electron/main/next-server-host.ts does,
# but with the Electron binary in Node mode (ELECTRON_RUN_AS_NODE=1).
# Usage: bash data/m1/run-packaged.sh [port] [app-dir]   app-dir defaults to "release"
set -u
PORT="${1:-30567}"
APP_DIR="${2:-release}"
ROOT="/c/Users/14011/Desktop/岗位简历工作台"
WIN_WIN="C:\\Users\\14011\\Desktop\\岗位简历工作台\\$APP_DIR\\win-unpacked"
WIN="$ROOT/$APP_DIR/win-unpacked"
RES="$WIN/resources"
STANDALONE="$RES/standalone"

export ELECTRON_RUN_AS_NODE=1
export NODE_ENV=production
export JADE_RUNTIME=desktop
export SQLITE_PATH="C:\\Users\\14011\\Desktop\\岗位简历工作台\\data\\accept\\jade.db"
export JADE_MIGRATIONS_DIR="$WIN_WIN\\resources\\drizzle\\migrations"
export AUTH_SECRET="2ac1cac2-8de7-42e2-8cca-d2706ede1982"
export PORT="$PORT"
export HOSTNAME=127.0.0.1
# puppeteer needs a writable temp dir; %TEMP% is not writable from this sandbox.
export TMPDIR="$ROOT/data/m1/tmp"
export TEMP="C:\\Users\\14011\\Desktop\\岗位简历工作台\\data\\m1\\tmp"
export TMP="$TEMP"
unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy NODE_USE_ENV_PROXY

mkdir -p "$TMPDIR"
cd "$STANDALONE" || exit 1
exec "$WIN/CareerWorkbench.exe" \
  "--require=$WIN_WIN\\resources\\next-title-guard.js" \
  server.js
