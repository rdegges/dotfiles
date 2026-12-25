#!/usr/bin/env bash
# A pass proves every Linux test file ran a registered case and the report
# accounted for every macOS case, private inventory skip and Himalaya probe.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
apt-get -o APT::Update::Error-Mode=any update -qq
apt-get install -y --no-install-recommends busybox curl \
  gawk git jq mawk openssh-client openssh-server original-awk procps python3 shfmt util-linux zsh
# Installing gawk changes /usr/bin/awk. The suite also expects a mawk run.
update-alternatives --set awk /usr/bin/mawk

scratch=$(mktemp -d)
export HOME="$scratch/home"
mkdir -p "$HOME" "$scratch/src" "$scratch/newer"
# Permission tests run as an unprivileged UID and need access to the scripts.
chmod 755 "$scratch"
curl -fsSL --retry 3 https://get.chezmoi.io -o "$scratch/install-chezmoi"
sh "$scratch/install-chezmoi" -b /usr/local/bin
npm install --global --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest
chezmoi --version
claude --version

archive="himalaya.$(uname -m)-linux.tgz"
releases=https://github.com/pimalaya/himalaya/releases
curl -fsSL --retry 3 "$releases/download/v1.2.0/$archive" -o "$scratch/himalaya.tgz"
tar -xzf "$scratch/himalaya.tgz" -C /usr/local/bin himalaya
curl -fsSL --retry 3 "$releases/latest/download/$archive" -o "$scratch/newer.tgz"
tar -xzf "$scratch/newer.tgz" -C "$scratch/newer" himalaya
himalaya --version
"$scratch/newer/himalaya" --version

# A linked worktree's .git points outside the mount. Give the tests a local
# index so git ls-files sees the same sources that chezmoi renders. Git refuses
# a repository owned by another user, so root must own the copy.
tar -C /src --exclude=./.git -cf - . | tar -C "$scratch/src" --no-same-owner -xf -
git -C "$scratch/src" init -q
git -C "$scratch/src" add -f .
cd "$scratch/src" || exit 1
shopt -s nullglob
files=(tests/*/*.test.mjs)
if (( ${#files[@]} == 0 )); then
  printf '%s\n' 'No tests matched tests/*/*.test.mjs' >&2
  exit 1
fi

# The same config test chooses mutually exclusive cases by the binary on PATH.
reporter=(--test-reporter=./tests/docker-report.mjs)
status=0
PATH="$scratch/newer:$PATH" node --test "${reporter[@]}" \
  --test-name-pattern='^PROPOSED CONTRACT: himalaya v2 or newer finds a backend for aihackers in this config$' \
  tests/himalaya/config.test.mjs > "$scratch/newer.json" || status=$?
node --test --test-concurrency=2 "${reporter[@]}" "${files[@]}" > "$scratch/suite.json" || status=$?
node tests/docker-report.mjs "$scratch/suite.json" "$scratch/newer.json"
exit "$status"
