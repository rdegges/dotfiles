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

# Tells the launch-agents loader that this apply runs inside the hourly job, so
# it does not try to reload that job. XPC_SERVICE_NAME did not carry the label
# on the Mac.
export LAUNCHD_JOB_LABEL=com.rdegges.chezmoi

marker="$HOME/.cron/logs/chezmoi.FAILED"
stamp="$HOME/.cron/logs/chezmoi.ok"

# launchd runs a job the Mac slept through as soon as the Mac wakes, often
# before the network is back. Skip that run quietly (see wait-for-network.sh),
# but write the marker when no run has succeeded in 24 hours. Any status but
# 1 (helper missing, or it cannot check) runs the job as before.
wait_for_network() {
    "${WAIT_FOR_NETWORK:-$HOME/.cron/wait-for-network.sh}"
    if [ $? -eq 1 ]; then
        printf '%s\n' "chezmoi-update: network not up; skipped"
        if [ ! -e "$marker" ] && [ -z "$(find "$stamp" -mmin -1440 2>/dev/null)" ]; then
            mkdir -p "${marker%/*}"
            printf '%s\n' "$(date '+%F %R') chezmoi: network check failed and no successful run in 24 hours (see ~/.cron/logs/chezmoi.log)" > "$marker"
        fi
        exit 0
    fi
}

# The HTTPS fetch uses an empty repository and home. URL-specific headers,
# cookie files, helpers and rewrites in the checkout cannot reach it.
fast_forward_update() (
    set -e
    src="$HOME/.local/share/chezmoi"
    url=https://github.com/rdegges/dotfiles.git
    [ -f "$HOME/.cron/$1-pull-enabled" ]
    physical=$(cd "$src" && pwd -P)
    [ "$physical" = "$src" ] && [ -d "$src/.git" ] && [ ! -L "$src/.git" ] || exit 1
    root=$(git -C "$src" rev-parse --show-toplevel)
    literal=$(git -C "$src" config --local --get-all remote.origin.url)
    effective=$(git -C "$src" remote get-url --all origin)
    branch=$(git -C "$src" symbolic-ref HEAD)
    upstream=$(git -C "$src" rev-parse --symbolic-full-name '@{upstream}')
    [ "$root" = "$src" ] && [ "$literal" = "$url" ] && [ "$effective" = "$url" ] || exit 1
    [ "$branch" = refs/heads/main ] && [ "$upstream" = refs/remotes/origin/main ] || exit 1
    dirty=$(git -C "$src" status --porcelain --untracked-files=all)
    [ -z "$dirty" ]

    scratch=$(mktemp -d)
    trap 'rm -rf "$scratch"' EXIT
    anonymous_git() {
        env -i HOME="$scratch" PATH="$PATH" GIT_CONFIG_NOSYSTEM=1 \
            GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/usr/bin/false GIT_ALLOW_PROTOCOL=https \
            GIT_OBJECT_DIRECTORY="$src/.git/objects" git -c credential.helper= \
            -c http.extraHeader= -c http.followRedirects=false "$@"
    }
    anonymous_git init -q --bare "$scratch/fetch"
    anonymous_git -C "$scratch/fetch" fetch --no-tags --no-recurse-submodules "$url" refs/heads/main
    tip=$(anonymous_git -C "$scratch/fetch" rev-parse --verify 'FETCH_HEAD^{commit}')
    git -C "$src" merge-base --is-ancestor HEAD "$tip"
    git -C "$src" update-ref refs/remotes/origin/main "$tip"
    git -C "$src" -c core.hooksPath=/dev/null merge --ff-only "$tip"
    head=$(git -C "$src" rev-parse --verify HEAD)
    dirty=$(git -C "$src" status --porcelain --untracked-files=all)
    [ "$head" = "$tip" ] && [ -z "$dirty" ] || exit 1
    "${CHEZMOI:-chezmoi}" --source "$src" apply --force
)

case "$#:$*" in
    0:) wait_for_network; "${CHEZMOI:-chezmoi}" update --force ;;
    1:services|1:agent) wait_for_network; fast_forward_update "$1" ;;
    *) printf '%s\n' 'chezmoi-update: invalid role argument'; false ;;
esac
rc=$?

if [ "$rc" -ne 0 ]; then
    printf '%s\n' "chezmoi-update: FAILED: exit $rc"
    mkdir -p "${marker%/*}"
    if [ "${1:-}" = services ] || [ "${1:-}" = agent ]; then
        printf '%s\n' "$1 pull/apply failed: exit $rc (see ~/.cron/logs/chezmoi.log)" > "$marker"
    else
        printf '%s\n' "$(date '+%F %R') chezmoi update failed: exit $rc (see ~/.cron/logs/chezmoi.log, then run 'chezmoi update')" > "$marker"
    fi
    exit "$rc"
fi

rm -f "$marker"
mkdir -p "${marker%/*}"
touch "$stamp"
printf '%s\n' "chezmoi-update: ok"
