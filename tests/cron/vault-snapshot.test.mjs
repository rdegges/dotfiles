import { testShells } from '../roles/shells.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

testShells('strict snapshots require a restored Personal worktree and mark every Git failure until recovery', (t, sh) => {
  const home = mkdtempSync(join(tmpdir(), 'vault-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { HOME: home, PATH: process.env.PATH }
  const vault = join(home, 'Vault/Personal')
  const git = (...args) => execFileSync('git', ['-C', vault, ...args], { env, encoding: 'utf8' }).trim()
  const marker = join(home, '.cron/logs/vault-snapshot.FAILED')
  const run = (ok, extra = {}) => {
    const r = spawnSync(sh, [new URL('../../dot_cron/executable_vault-snapshot.sh', import.meta.url).pathname, '--strict', vault], { env: { ...env, ...extra } })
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
}, 'sh')

const SCRIPT = new URL('../../dot_cron/executable_vault-snapshot.sh', import.meta.url).pathname
function vaults(t) {
  const home = mkdtempSync(join(tmpdir(), 'vault-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { HOME: home, PATH: process.env.PATH }
  const git = (vault, ...args) => execFileSync('git', ['-C', join(home, 'Vault', vault), ...args], { env, encoding: 'utf8' }).trim()
  for (const name of ['Personal', 'Work']) {
    mkdirSync(join(home, 'Vault', name), { recursive: true })
    git(name, 'init', '-q')
    git(name, 'config', 'user.name', 'owner')
    git(name, 'config', 'user.email', 'owner@example.org')
    git(name, 'commit', '--allow-empty', '-qm', 'history')
    writeFileSync(join(home, 'Vault', name, 'note.md'), 'changed ' + name)
  }
  const run = (...args) => spawnSync('sh', [SCRIPT, ...args], { env, encoding: 'utf8' })
  return { home, git, run, marker: join(home, '.cron/logs/vault-snapshot.FAILED'), count: v => git(v, 'rev-list', '--count', 'HEAD') }
}

test('strict mode commits only Personal and leaves the Work vault untouched', t => {
  const v = vaults(t)
  const r = v.run('--strict', join(v.home, 'Vault/Personal'))
  assert.equal(r.status, 0, r.stderr)
  assert.equal(v.count('Personal'), '2')
  assert.equal(v.count('Work'), '1')
  assert.match(v.git('Personal', 'log', '-1', '--format=%s'), /^snapshot: Personal @ \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  assert.equal(existsSync(v.marker), false)
})

for (const args of [['--strict'], ['--strict', 'Vault/Personal'], ['--strict', 'HOME/Vault/Personal/'], ['--strict', 'HOME/Vault/Work'],
  ['--strict', 'HOME/Vault/Personal', 'extra'], ['--lenient', 'HOME/Vault/Personal'], ['']]) {
  test('strict argument ' + JSON.stringify(args) + ' is rejected with a marker and no commit', t => {
    const v = vaults(t)
    const r = v.run(...args.map(a => a.replace('HOME', v.home)))
    assert.equal(r.status, 1, r.stderr)
    assert.match(readFileSync(v.marker, 'utf8'), /invalid strict vault argument/)
    assert.equal(v.count('Personal'), '1')
    assert.equal(v.count('Work'), '1')
  })
}

test('legacy mode (no arguments) still snapshots both vaults and skips one mid-merge', t => {
  const v = vaults(t)
  writeFileSync(join(v.home, 'Vault/Work/.git/MERGE_HEAD'), '')
  const r = v.run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok {3}.*Vault\/Personal: committed 1 file\(s\)/)
  assert.match(r.stdout, /skip .*Vault\/Work: rebase\/merge in progress/)
  assert.equal(v.count('Personal'), '2')
  assert.equal(v.count('Work'), '1')
  assert.equal(existsSync(v.marker), false)
})
