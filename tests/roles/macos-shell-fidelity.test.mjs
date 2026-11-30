import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// The suite runs target scripts under CRC_MACOS_SH as a stand-in for macOS
// /bin/bash and /bin/sh. A pass there proves macOS behaviour only where the
// stand-in behaves like macOS. Each expected output below was recorded from
// the real shells on macOS 27.2.1 (/bin/bash 3.2.57(1)-release, arm64-apple-darwin26;
// /bin/sh -> /bin/bash): `env -i PATH=/usr/bin:/bin /bin/bash -c '<probe>'`,
// stdout with whitespace collapsed. Each probe is an errexit or nounset rule
// that the target scripts or their tests depend on.
const recorded = [
  // Pre-4.1 rules the lint in errexit.test.mjs exists for.
  ['set -e; [[ 1 == 2 ]]; echo CONT', 'CONT'],
  ['set -e; (( 0 )); echo CONT', 'CONT'],
  ['set -e; true && [[ 1 == 2 ]]; echo CONT', 'CONT'],
  ['set -e; f() { [[ 1 == 2 ]]; }; f; echo CONT', ''],
  ['set -eu; trap "echo TRAP" ERR; [[ 1 == 2 ]] || false; echo CONT', 'TRAP'],
  ['set -e; x=$(exit 3); echo CONT', ''],
  ['set -u; a=(); echo "${a[@]}"; echo CONT', ''],
  // macOS stops on a failed subshell or a piped loop that errexit ended.
  ['set -e; ( exit 3 ); echo CONT', ''],
  ['set -e; ( false; echo inner ); echo CONT', ''],
  ['set -e; ( [[ 1 == 2 ]] ); echo CONT', ''],
  ['set -e; printf "a\\n" | while read x; do false; done; echo CONT', ''],
  ['set -eu; trap "echo TRAP" ERR; ( false ); echo CONT', ''],
]

for (const interpreter of ['bash', 'sh']) {
  test('the macOS stand-in ' + interpreter + ' matches recorded macOS /bin/' + interpreter + ' errexit behaviour', {
    skip: !process.env.CRC_MACOS_SH && 'CRC_MACOS_SH is unset (run tests/run-in-docker.sh)',
  }, t => {
    const bin = mkdtempSync(join(tmpdir(), 'fidelity-'))
    t.after(() => rmSync(bin, { recursive: true, force: true }))
    const shell = join(bin, interpreter)
    symlinkSync(realpathSync(process.env.CRC_MACOS_SH), shell)
    const mismatches = []
    for (const [probe, expected] of recorded) {
      const r = spawnSync(shell, ['-c', probe], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
      const actual = r.stdout.split(/\s+/).filter(Boolean).join(' ')
      if (actual !== expected) mismatches.push(`${probe}\n    macOS: [${expected}]  stand-in: [${actual}]`)
    }
    assert.deepEqual(mismatches, [], 'stand-in differs from macOS:\n  ' + mismatches.join('\n  '))
  })
}
