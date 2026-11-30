#!/usr/bin/env bash
# Pull a clean Sightline checkout and restart the app.
# If the working tree is dirty, do not pull and do not restart.
set -euo pipefail

ROOT="$(cd "${SIGHTLINE_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}" && pwd)"
cd "$ROOT"
GIT="${GIT:-git}"
NODE="${NODE:-node}"

dirty="$("$GIT" status --porcelain)"
if [[ -n "$dirty" ]]; then
  echo "Working tree is dirty; not pulling."
  exit 0
fi

"$GIT" pull --ff-only
mkdir -p "$ROOT/run"
pidfile="$ROOT/run/sightline.pid"
if [[ -f "$pidfile" ]]; then
  old="$(tr -d '[:space:]' < "$pidfile" || true)"
  if [[ -n "$old" ]] && kill -0 "$old" 2>/dev/null; then
    kill "$old" || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      if ! kill -0 "$old" 2>/dev/null; then
        break
      fi
      sleep 0.2
    done
  fi
fi

if command -v setsid >/dev/null 2>&1; then
  setsid "$NODE" "$ROOT/src/server.js" >> "$ROOT/run/sightline.log" 2>&1 < /dev/null &
else
  nohup "$NODE" "$ROOT/src/server.js" >> "$ROOT/run/sightline.log" 2>&1 < /dev/null &
fi
echo $! > "$pidfile"
echo "Updated and restarted."
