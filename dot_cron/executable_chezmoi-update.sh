#!/bin/sh
# Pull and apply the dotfiles (`chezmoi update --force`) for the hourly cron job.
#
# A failed apply used to go unnoticed: chezmoi stops at the first failed run_
# script, so every later script is skipped too, and cron output only lands in a
# log nobody reads. Now a failure writes ~/.cron/logs/chezmoi.FAILED, and every
# new shell prints it (dot_zshrc) until a later run succeeds.
#
# CHEZMOI overrides the chezmoi command, which lets a test stub it.

set -u

marker="$HOME/.cron/logs/chezmoi.FAILED"
stamp="$HOME/.cron/logs/chezmoi.ok"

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
# but write the marker when no run has succeeded in 24 hours. Any status but
# 1 (helper missing or stuck, or it cannot check) runs the job as before.
wait_for_network() {
    limit 5m "${WAIT_FOR_NETWORK:-$HOME/.cron/wait-for-network.sh}"
    if [ $? -eq 1 ]; then
        printf '%s\n' "chezmoi-update: network not up; skipped"
        if [ ! -e "$marker" ] && [ -z "$(find "$stamp" -mmin -1440 2>/dev/null)" ]; then
            mkdir -p "${marker%/*}"
            printf '%s\n' "$(date '+%F %R') chezmoi: network check failed and no successful run in 24 hours (see ~/.cron/logs/chezmoi.log)" > "$marker"
        fi
        exit 0
    fi
}

wait_for_network
limit 3h "${CHEZMOI:-chezmoi}" update --force
rc=$?

if [ "$rc" -ne 0 ]; then
    why="exit $rc"
    case $rc in
        124) why="$why, stopped at the 3-hour limit" ;;
        137) why="$why, killed, maybe at the 3-hour limit" ;;
    esac
    printf '%s\n' "chezmoi-update: FAILED: $why"
    mkdir -p "${marker%/*}"
    printf '%s\n' "$(date '+%F %R') chezmoi update failed: $why (see ~/.cron/logs/chezmoi.log, then run 'chezmoi update')" > "$marker"
    exit "$rc"
fi

rm -f "$marker"
mkdir -p "${marker%/*}"
touch "$stamp"
printf '%s\n' "chezmoi-update: ok"
