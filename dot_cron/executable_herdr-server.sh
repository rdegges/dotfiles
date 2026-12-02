#!/bin/sh
# The TUI starts a detached server that a saved SSH machine can attach to.
set -u
log_base="$HOME/.cron/logs/herdr-server"

fail() {
    printf '%s\n' "herdr-server: $1 (see ~/.cron/logs/herdr-server.log)" > "$log_base.FAILED"
    printf '%s\n' "$1" >&2
    exit 1
}

ok() {
    printf '%s\n' "$1"
    touch "$log_base.ok" && rm -f "$log_base.FAILED" || exit 1
    exit 0
}

cd "$HOME" || fail "cannot enter home directory"
command -v herdr >/dev/null 2>&1 || fail "herdr not found"
status_file=$(mktemp "${TMPDIR:-/tmp}/herdr-status.XXXXXXXX") || fail "cannot create status file"
trap 'rm -f "$status_file"' EXIT

# macOS ships no timeout. Count one-second sleeps, including time spent
# waiting for a status command, so a stuck probe cannot keep the job alive.
tick() {
    sleep 1
    remaining=$((remaining - 1))
}

running() {
    herdr status server --json > "$status_file" &
    probe=$!
    while kill -0 "$probe" 2>/dev/null; do
        if [ "$remaining" -eq 0 ]; then
            kill -KILL "$probe" 2>/dev/null
            wait "$probe" 2>/dev/null
            return 1
        fi
        tick
    done
    wait "$probe" && flag_is_true running
}

flag_is_true() {
    value=$(plutil -extract "$1" raw -expect bool -o - "$status_file" 2>/dev/null) && [ "$value" = true ]
}

remaining=30
if running; then ok "already running; left alone"; fi
[ "$remaining" -gt 0 ] || fail "initial server status timed out"

# The client refuses a 0x0 grid. Stay above its 64-column mobile_width_threshold.
rows=50
cols=200
script -q /dev/null /bin/sh -c \
    "stty rows $rows cols $cols && [ \"\$(stty size)\" = \"$rows $cols\" ] && exec herdr; exit 97" < /dev/null &
script_pid=$!

ready=false
remaining=30
while [ "$remaining" -gt 0 ]; do
    tick
    kill -0 "$script_pid" 2>/dev/null || break
    if running && flag_is_true capabilities.detached_server_daemon; then
        ready=true
        break
    fi
done

if kill -HUP "$script_pid" 2>/dev/null; then
    remaining=5
    while kill -0 "$script_pid" 2>/dev/null && [ "$remaining" -gt 0 ]; do tick; done
    if kill -0 "$script_pid" 2>/dev/null; then kill -KILL "$script_pid"; fi
else
    ready=false
fi
wait "$script_pid" 2>/dev/null
[ "$?" -ne 97 ] || fail "could not set the terminal size or start the client"
[ "$ready" = true ] || fail "client exited or detached server did not become ready within 30s"
ok "detached server ready"
