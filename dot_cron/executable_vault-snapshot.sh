#!/bin/sh
# Hourly commit of every Obsidian vault that is a git repo.
#
# This is the undo button for AI-driven vault maintenance: Obsidian Sync has no
# usable version history, and its file-recovery plugin does not capture writes
# made outside the app. Hourly (not every 10 min) so `git log` stays a readable
# audit trail rather than 50k/year of noise.
#
# Vaults are listed explicitly. A vault that does not exist, or is not yet a git
# repo, is skipped silently -- that is the normal state mid-migration.

set -u

if [ "$#" -gt 0 ]; then
    marker="$HOME/.cron/logs/vault-snapshot.FAILED"
    mkdir -p "${marker%/*}" || exit 1
    fail() { printf '%s\n' "vault-snapshot: $1" > "$marker"; exit 1; }
    vault="$HOME/Vault/Personal"
    [ "$#" = 2 ] && [ "$1" = --strict ] && [ "$2" = "$vault" ] || fail 'invalid strict vault argument'
    unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
    [ ! -L "$vault/.git" ] || fail 'unexpected Git directory symlink'
    [ "$(cd "$vault" && pwd -P)" = "$vault" ] &&
        [ "$(git -C "$vault" rev-parse --show-toplevel)" = "$vault" ] || fail 'expected Personal Git worktree'
    git -C "$vault" rev-parse --verify 'HEAD^{commit}' >/dev/null || fail 'restore the existing vault history'
    gitdir=$(git -C "$vault" rev-parse --absolute-git-dir) || fail 'cannot locate Git directory'
    # A .git file can point at the dotfiles repository while --show-toplevel
    # still prints the vault. Check the paths Git registered for this repo.
    worktrees=$(git -C "$vault" worktree list --porcelain) || fail 'cannot list Git worktrees'
    printf '%s\n' "$worktrees" | grep -Fx "worktree $vault" >/dev/null || fail 'vault is not a registered worktree'
    for state in MERGE_HEAD rebase-merge rebase-apply; do
        [ ! -e "$gitdir/$state" ] || fail 'merge or rebase in progress'
    done
    git -C "$vault" add -A || fail 'git add failed'
    git -C "$vault" diff --cached --quiet
    case $? in
        0) ;;
        1) git -C "$vault" commit -qm "snapshot: Personal @ $(date '+%F %R')" || fail 'git commit failed' ;;
        *) fail 'git diff failed' ;;
    esac
    rm -f "$marker"
    exit $?
fi

for vault in "$HOME/Vault/Personal" "$HOME/Vault/Work"; do
    [ -d "$vault/.git" ] || continue

    # Never snapshot mid-rebase/merge; committing then would bake in a half state.
    if [ -e "$vault/.git/rebase-merge" ] || [ -e "$vault/.git/MERGE_HEAD" ]; then
        printf '%s\n' "skip $vault: rebase/merge in progress"
        continue
    fi

    git -C "$vault" add -A || { printf '%s\n' "fail $vault: git add"; continue; }

    if git -C "$vault" diff --cached --quiet; then
        printf '%s\n' "skip $vault: no changes"
    else
        n=$(git -C "$vault" diff --cached --name-only | wc -l | tr -d ' ')
        git -C "$vault" commit -q -m "snapshot: $n file(s) @ $(date -Iseconds)" \
            && printf '%s\n' "ok   $vault: committed $n file(s)" \
            || printf '%s\n' "fail $vault: git commit"
    fi
done
