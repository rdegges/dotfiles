// The part of dot_zshrc that warns about a scheduled job with no recent good run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ZSHRC = readFileSync(new URL('../../dot_zshrc', import.meta.url), 'utf8')
const warning = (job, days) => `\x1b[33mcron: the ${job} job has had no good run for more than ${days} days (see ~/.cron/logs/${job}.log)\x1b[0m\n`

// files: path under ~/.cron -> age in days.
function shell(t, files) {
  const home = mkdtempSync(join(tmpdir(), 'stale-jobs-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, '.cron/logs'), { recursive: true })
  for (const [file, days] of Object.entries(files)) {
    const path = join(home, '.cron', file)
    writeFileSync(path, 'text\n')
    if (file.endsWith('.sh')) chmodSync(path, 0o755)
    const when = new Date(Date.now() - days * 86400e3)
    utimesSync(path, when, when)
  }
  const r = spawnSync('zsh', ['-f', '-c', ZSHRC], { encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin' } })
  assert.equal(r.stderr, '')
  return r.stdout
}
const scripts = (days) => ({ 'chezmoi-update.sh': days, 'update.sh': days })

for (const [name, files, expected] of [
  ['a Mac without the jobs', {}, ''],
  ['recent good runs', { ...scripts(90), 'logs/chezmoi.ok': 2.9, 'logs/update.ok': 6.9 }, ''],
  ['old good runs', { ...scripts(0), 'logs/chezmoi.ok': 3.1, 'logs/update.ok': 7.1 }, warning('chezmoi', 3) + warning('update', 7)],
  ['a new Mac before the first runs', scripts(0), ''],
  ['jobs that never ran', scripts(9), warning('chezmoi', 3) + warning('update', 7)],
  ['a failure marker, which replaces the warning', { ...scripts(9), 'logs/chezmoi.FAILED': 9, 'logs/update.ok': 0 }, '\x1b[31mcron: text\x1b[0m\n'],
]) test(name, (t) => assert.equal(shell(t, files), expected))
