#!/usr/bin/env bash
# A pass proves every tests/**/*.test.mjs file ran a registered case and every
# required case passed in Linux. The two private inventory checks can skip
# without their input files. The report names each skip and counts TODOs.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
apt-get -o APT::Update::Error-Mode=any update -qq
apt-get install -y --no-install-recommends bison build-essential autotools-dev busybox curl \
  ffmpeg gawk git mawk mkvtoolnix openssh-client openssh-server original-awk procps python3 shfmt util-linux zsh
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

curl -fsSL --retry 3 https://ftp.gnu.org/gnu/bash/bash-3.2.57.tar.gz -o "$scratch/bash.tgz"
printf '%s  %s\n' 3fa9daf85ebf35068f090ce51283ddeeb3c75eb5bc70b1a4a7cb05868bfe06a4 "$scratch/bash.tgz" | sha256sum -c -
tar -xzf "$scratch/bash.tgz" -C "$scratch"
build="$scratch/bash-3.2.57"
# Bash 3.2 predates arm64 and uses pre-C99 declarations.
cp /usr/share/misc/config.{guess,sub} "$build/support/"
cd "$build" || exit 1
CC='gcc -std=gnu89 -fpermissive -Wno-error -Wno-implicit-function-declaration -Wno-int-conversion -Wno-incompatible-pointer-types -Wno-implicit-int -Wno-return-mismatch' \
  ./configure --disable-nls --without-bash-malloc > "$scratch/configure.log" || { cat "$scratch/configure.log"; exit 1; }
make -j4 bash > "$scratch/make.log" 2>&1 || { cat "$scratch/make.log"; exit 1; }
export CRC_MACOS_SH="$scratch/sh"
ln -s "$build/bash" "$CRC_MACOS_SH"
"$CRC_MACOS_SH" -c '[[ $BASH_VERSION == 3.2.* ]] && shopt -oq posix'

# A linked worktree's .git points outside the mount. Give the tests a local
# index so git ls-files sees the same sources that chezmoi renders.
tar -C /src --exclude=./.git -cf - . | tar -C "$scratch/src" -xf -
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
