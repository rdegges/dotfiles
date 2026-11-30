#!/bin/bash
# Include indirect users of CRC_MACOS_SH through the shared shell fixture.
set -eu -o pipefail
fidelity=tests/roles/macos-shell-fidelity.test.mjs
test -f "$fidelity"
matches=$(/usr/bin/grep -rlE --include='*.test.mjs' 'CRC_MACOS_SH|macosShell|testShells' tests)
test -n "$matches"
printf '%s\n' "$matches" "$fidelity" | LC_ALL=C sort -u
