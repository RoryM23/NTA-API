#!/bin/bash
set -e
cd "$(dirname "$0")"

case "${NGROK_ENABLED:-0}" in
    0) exec node --max-old-space-size=6000 app.js ;;
    1) ;;
    *) echo "NGROK_ENABLED must be 0 or 1" >&2; exit 1 ;;
esac

if ! command -v ngrok >/dev/null 2>&1; then
    echo "ngrok is enabled but was not found on PATH" >&2
    exit 1
fi

ngrok_config=()
if [ -n "${NGROK_CONFIG:-}" ]; then
    ngrok_config=(--config "$NGROK_CONFIG")
fi
ngrok config check "${ngrok_config[@]}"

api_pid=
ngrok_pid=
cleanup() {
    trap - EXIT INT TERM
    [ -z "$api_pid" ] || kill "$api_pid" 2>/dev/null || true
    [ -z "$ngrok_pid" ] || kill "$ngrok_pid" 2>/dev/null || true
    [ -z "$api_pid" ] || wait "$api_pid" 2>/dev/null || true
    [ -z "$ngrok_pid" ] || wait "$ngrok_pid" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

node --max-old-space-size=6000 app.js &
api_pid=$!
ngrok start --all "${ngrok_config[@]}" &
ngrok_pid=$!

while kill -0 "$api_pid" 2>/dev/null && kill -0 "$ngrok_pid" 2>/dev/null; do
    sleep 0.2
done

if ! kill -0 "$api_pid" 2>/dev/null; then
    stopped=API
    if wait "$api_pid"; then status=0; else status=$?; fi
    api_pid=
else
    stopped=ngrok
    if wait "$ngrok_pid"; then status=0; else status=$?; fi
    ngrok_pid=
fi
echo "$stopped stopped with status $status" >&2
if [ "$status" -eq 0 ]; then exit 1; fi
exit "$status"