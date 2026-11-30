import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('strict snapshots require a restored Personal worktree and mark every Git failure until recovery', t => {
  const home = mkdtempSync(join(tmpdir(), 'vault-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { HOME: home, PATH: process.env.PATH }
  const vault = join(home, 'Vault/Personal')
  const git = (...args) => execFileSync('git', ['-C', vault, ...args], { env, encoding: 'utf8' }).trim()
  const marker = join(home, '.cron/logs/vault-snapshot.FAILED')
  const run = (ok, extra = {}) => {
    const r = spawnSync('sh', [new URL('../../dot_cron/executable_vault-snapshot.sh', import.meta.url).pathname, '--strict', vault], { env: { ...env, ...extra } })
    assert.equal(r.status === 0, ok, String(r.stderr))
    assert.equal(existsSync(marker), !ok)
  }
  run(false)
  mkdirSync(vault, { recursive: true })
  execFileSync('git', ['-C', home, 'init', '-q'], { env })
  run(false)
  execFileSync('git', ['-C', home, '-c', 'user.name=owner', '-c', 'user.email=owner@example.org',
    'commit', '--allow-empty', '-qm', 'dotfiles history'], { env })
  const dotfilesHead = execFileSync('git', ['-C', home, 'rev-parse', 'HEAD'], { env, encoding: 'utf8' })
  writeFileSync(join(vault, '.git'), 'gitdir: ' + join(home, '.git') + '\n')
  run(false)
  rmSync(join(vault, '.git'))
  git('init', '-q')
  run(false)
  git('config', 'user.name', 'owner')
  git('config', 'user.email', 'owner@example.org')
  git('commit', '--allow-empty', '-qm', 'history from archive')
  writeFileSync(join(vault, 'note'), 'snapshot me')
  for (const name of ['MERGE_HEAD', 'rebase-apply', 'rebase-merge', 'index.lock']) {
    const state = join(vault, '.git', name)
    writeFileSync(state, '')
    run(false)
    rmSync(state)
  }
  const hook = join(vault, '.git/hooks/pre-commit')
  writeFileSync(hook, '#!/bin/sh\nexit 8\n', { mode: 0o755 })
  run(false)
  rmSync(hook)
  mkdirSync(join(home, 'bin'))
  writeFileSync(join(home, 'bin/git'), '#!/bin/sh\n[ "$3" = diff ] && exit 128\nexec /usr/bin/git "$@"\n', { mode: 0o755 })
  run(false, { PATH: join(home, 'bin') + ':' + env.PATH })
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  run(true)
  run(true)
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(execFileSync('git', ['-C', home, 'rev-parse', 'HEAD'], { env, encoding: 'utf8' }), dotfilesHead)
})
