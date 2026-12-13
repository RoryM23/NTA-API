#!/bin/bash
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
tmp=$(mktemp -d)
launcher_pid=
cleanup() {
    if [ -n "$launcher_pid" ]; then
        kill "$launcher_pid" 2>/dev/null || true
        wait "$launcher_pid" 2>/dev/null || true
    fi
    rm -f "$tmp/node" "$tmp/ngrok" "$tmp/log" "$tmp/node-ready" \
        "$tmp/ngrok-ready" "$tmp/out"
    rmdir "$tmp"
}
trap cleanup EXIT

cat > "$tmp/node" <<'EOF'
#!/bin/bash
echo "node:$*" >> "$TEST_DIR/log"
if [ "${TEST_DEFAULT:-0}" = 1 ]; then exit 0; fi
trap 'echo node-stopped >> "$TEST_DIR/log"; exit 0' TERM
touch "$TEST_DIR/node-ready"
while :; do sleep 0.1; done
EOF
cat > "$tmp/ngrok" <<'EOF'
#!/bin/bash
echo "ngrok:$*" >> "$TEST_DIR/log"
if [ "$1" = config ]; then exit "${TEST_CHECK_STATUS:-0}"; fi
trap 'echo ngrok-stopped >> "$TEST_DIR/log"; exit 0' TERM
while [ ! -f "$TEST_DIR/node-ready" ]; do sleep 0.1; done
touch "$TEST_DIR/ngrok-ready"
if [ "${TEST_NGROK_FAIL:-0}" = 1 ]; then exit 7; fi
while :; do sleep 0.1; done
EOF
chmod +x "$tmp/node" "$tmp/ngrok"
export TEST_DIR="$tmp" PATH="$tmp:$PATH"

TEST_DEFAULT=1 bash "$root/run.sh"
grep -Fqx 'node:--max-old-space-size=6000 app.js' "$tmp/log"
if grep -q '^ngrok:' "$tmp/log"; then
    echo "ngrok started without being enabled" >&2
    exit 1
fi

: > "$tmp/log"
if NGROK_ENABLED=1 TEST_CHECK_STATUS=4 bash "$root/run.sh" > "$tmp/out" 2>&1; then
    echo "invalid ngrok configuration was accepted" >&2
    exit 1
fi
if grep -q '^node:' "$tmp/log"; then
    echo "API started despite invalid ngrok configuration" >&2
    exit 1
fi

: > "$tmp/log"
status=0
NGROK_ENABLED=1 NGROK_CONFIG="$tmp/config with spaces.yml" TEST_NGROK_FAIL=1 \
    bash "$root/run.sh" > "$tmp/out" 2>&1 || status=$?
[ "$status" -eq 7 ]
grep -Fqx "ngrok:config check --config $tmp/config with spaces.yml" "$tmp/log"
grep -Fqx "ngrok:start --all --config $tmp/config with spaces.yml" "$tmp/log"
grep -Fqx 'node-stopped' "$tmp/log"
grep -q 'INFO Checking ngrok configuration' "$tmp/out"
grep -q 'INFO Starting ngrok with all configured endpoints' "$tmp/out"
grep -Eq 'INFO ngrok process launched \(PID [0-9]+\); tunnel connectivity not yet verified' "$tmp/out"
grep -q 'ERROR ngrok stopped with status 7' "$tmp/out"

rm -f "$tmp/node-ready" "$tmp/ngrok-ready"
: > "$tmp/log"
status=0
NGROK_ENABLED=1 TEST_DEFAULT=1 bash "$root/run.sh" > "$tmp/out" 2>&1 || status=$?
[ "$status" -eq 1 ]
grep -q 'ERROR API stopped with status 0' "$tmp/out"

rm -f "$tmp/node-ready" "$tmp/ngrok-ready"
: > "$tmp/log"
NGROK_ENABLED=1 bash "$root/run.sh" > "$tmp/out" 2>&1 &
launcher_pid=$!
for attempt in $(seq 1 100); do
    [ ! -f "$tmp/ngrok-ready" ] || break
    sleep 0.1
done
[ -f "$tmp/ngrok-ready" ]
kill -TERM "$launcher_pid"
status=0
wait "$launcher_pid" || status=$?
launcher_pid=
[ "$status" -eq 143 ]
grep -Fqx 'node-stopped' "$tmp/log"
grep -Fqx 'ngrok-stopped' "$tmp/log"
grep -Eq 'INFO Stopping ngrok process \(PID [0-9]+\)' "$tmp/out"

echo "run.sh integration tests passed"
