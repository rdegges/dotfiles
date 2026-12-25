import { testShells } from './shells.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { source } from './render.mjs'

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'bootstrap-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home')
  for (const dir of [home, join(base, 'bin')]) mkdirSync(dir)
  return { base, home }
}

testShells('bootstrap requires an explicit legacy argument before its first installer', (t, bash) => {
  const f = fixture(t)
  const guard = join(f.base, 'trace')
  // Stop the authorized path at its first action, before any installer or key generator.
  writeFileSync(guard, `trap 'if [[ $BASH_COMMAND == *"Installing Homebrew..."* ]]; then touch "$HOME/started"; exit 19; fi' DEBUG\n`)
  for (const args of [[], ['agent'], ['typo'], ['legacy', 'agent'], ['legacy']]) {
    const r = spawnSync(bash, [join(source, 'bootstrap.sh'), ...args], { env: { HOME: f.home, PATH: '/bin:/usr/bin', BASH_ENV: guard } })
    const legacy = args.length === 1 && args[0] === 'legacy'
    assert.equal(r.status, legacy ? 19 : 2)
    assert.equal(existsSync(join(f.home, 'started')), legacy)
  }
})

testShells('a saved agent role rejects even bootstrap.sh legacy before generating a key', (t, bash) => {
  const f = fixture(t)
  const bin = join(f.base, 'bin')
  const guard = join(f.base, 'stop-at-keygen')
  // The real brew shellenv on a runner can put Homebrew ahead of the fixture's PATH.
  writeFileSync(guard, `brew() { return 0; }
trap 'if [[ $BASH_COMMAND == *"Creating SSH key..."* ]]; then touch "$HOME/keygen"; exit 19; fi' DEBUG\n`)
  for (const name of ['brew', 'curl']) writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  mkdirSync(join(f.home, '.config/chezmoi'), { recursive: true })
  for (const role of ['agent', 'typo', 'legacy']) {
    writeFileSync(join(f.home, '.config/chezmoi/chezmoi.toml'), `[data]\nrole = "${role}"\n`)
    const r = spawnSync(bash, [join(source, 'bootstrap.sh'), 'legacy'], {
      env: { HOME: f.home, PATH: bin + ':' + process.env.PATH, BASH_ENV: guard },
    })
    assert.equal(r.status, role === 'legacy' ? 19 : 2, String(r.stderr))
    assert.equal(existsSync(join(f.home, 'keygen')), role === 'legacy')
  }
})
