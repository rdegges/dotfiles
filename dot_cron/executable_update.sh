#!/bin/sh
# The daily software update for this Mac: one launchd job (com.rdegges.update),
# one log (~/.cron/logs/update.log), one marker.
#
# It replaces seven jobs (brew, brew-cleanup, asdf, pipx, oh-my-zsh, codex, cf)
# that each had a schedule and a log, and most of which failed without a
# signal. Every step runs, also after an earlier step fails. A step whose tool
# is not installed is skipped.
#
# A failed step writes ~/.cron/logs/update.FAILED with the names of the failed
# steps, and every new shell prints it (dot_zshrc) until a later pass has no
# failure. cf-update.sh keeps its own log and marker (chezmoi also runs it on
# a Node bump), so its status does not count here.
#
# Every tool comes from PATH, which lets a test stub each one.

set -u

logs="$HOME/.cron/logs"
marker="$logs/update.FAILED"
stamp="$logs/update.ok"
mkdir -p "$logs"

case "$#:$*" in
    0:) role=legacy ;;
    1:agent|1:services) role=$1 ;;
    *) printf '%s\n' 'update: invalid role argument' > "$marker"; exit 2 ;;
esac

# limit <time> <command...>: stop a command that hangs, so a stuck job cannot
# block every later run without a word (launchd never starts a second copy). It
# returns 124 when the time is up, or 137 when the command ignored the first signal
# and gtimeout killed it. gtimeout comes from coreutils (Brewfile); without
# it, or in a terminal, where a person may have to answer a prompt, there is no limit.
if [ -t 0 ]; then TO=; else TO=$(command -v gtimeout || command -v timeout); fi
limit() {
    t=$1
    shift
    if [ -z "$TO" ]; then "$@"; return; fi
    "$TO" -k 30 "$t" "$@"
    rc=$?
    case $rc in 124 | 137) printf '%s\n' "exit $rc: stopped, limit $t" >&2 ;; esac
    return "$rc"
}

# launchd runs a job the Mac slept through as soon as the Mac wakes, often
# before the network is back. Skip that run quietly (see wait-for-network.sh),
# but write the marker when no pass has succeeded in 72 hours. Any status but
# 1 (helper missing or stuck, or it cannot check) runs the pass as before.
limit 5m "${WAIT_FOR_NETWORK:-$HOME/.cron/wait-for-network.sh}"
if [ $? -eq 1 ]; then
    printf '%s\n' "update: network not up; skipped"
    if [ ! -e "$marker" ] && [ -z "$(find "$stamp" -mmin -4320 2>/dev/null)" ]; then
        printf '%s\n' "$(date '+%F %R') update: network check failed and no successful run in 72 hours (see ~/.cron/logs/update.log)" > "$marker"
    fi
    exit 0
fi

failed=
have() { command -v "$1" >/dev/null 2>&1; }

# step <name> <command...>: run one updater with no stdin, so nothing can wait
# for an answer. A failure is recorded and the pass goes on.
step() {
    name=$1
    shift
    printf '%s\n' "== $name"
    "$@" < /dev/null
    rc=$?
    if [ "$rc" -ne 0 ]; then
        printf '%s\n' "update: $name FAILED: exit $rc"
        case $rc in 124) name="$name(time limit)" ;; 137) name="$name(killed)" ;; esac
        failed="$failed $name"
    fi
}

brew_all() {
    # Plain `brew upgrade` covers formulae and casks. No --greedy: it downloads
    # apps again that update themselves. --no-quit never closes an app in use.
    limit 15m brew update --quiet && limit 3h brew upgrade --quiet --no-quit && limit 15m brew cleanup --prune=30 --quiet
}

have brew && step brew brew_all
# No `mas upgrade` for App Store apps: mas 7 runs it through sudo, which needs
# a password that no launchd job can give. The App Store updates its own apps
# (System Settings > App Store > Automatic Updates).
# Plugin repos only: the installed versions stay pinned by ~/.tool-versions,
# and tool-versions-bump.sh (below) proposes new pins.
[ "$role" != services ] && have asdf && step asdf limit 15m asdf plugin update --all
[ "$role" != services ] && have pipx && step pipx limit 1h pipx upgrade-all
[ -d "$HOME/.oh-my-zsh/.git" ] && step oh-my-zsh limit 15m git -C "$HOME/.oh-my-zsh" pull -q
# The explicit path, so an asdf shim or an old Homebrew install cannot answer.
[ "$role" != services ] && [ -x "$HOME/.local/bin/codex" ] && step codex limit 15m "$HOME/.local/bin/codex" update

for job in cf; do
    if [ "$role" != services ] && [ -x "$HOME/.cron/$job-update.sh" ]; then
        printf '%s\n' "== $job (log: ~/.cron/logs/$job.log)"
        { date; "$HOME/.cron/$job-update.sh"; } > "$logs/$job.log" 2>&1 < /dev/null
    fi
done

# Personal Macs only (.chezmoiignore).
[ "$role" = legacy ] && [ -x "$HOME/.cron/tool-versions-bump.sh" ] && step tool-versions limit 15m "$HOME/.cron/tool-versions-bump.sh"

if [ -n "$failed" ]; then
    printf '%s\n' "update: FAILED:$failed"
    printf '%s\n' "$(date '+%F %R') update failed:$failed (see ~/.cron/logs/update.log)" > "$marker"
    exit 1
fi

rm -f "$marker"
touch "$stamp"
printf '%s\n' "update: ok"
