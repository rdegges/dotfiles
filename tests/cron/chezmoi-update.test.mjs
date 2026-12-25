// Behavior of the hourly dotfiles updater (dot_cron/executable_chezmoi-update.sh),
// its failure banner in dot_zshrc, and the launchd agent that runs it.
//
// Run from the repo root (zsh is needed for the banner tests, and chezmoi and
// python3 for the agent and real-apply tests; without zsh or chezmoi those
// tests skip):
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'apt-get update -qq && apt-get install -y -qq zsh >/dev/null &&
//      sh -c "$(curl -fsLS get.chezmoi.io)" -- -b /usr/local/bin &&
//      node --test tests/cron/'
//
// What a pass proves: with a stub chezmoi (on PATH or via CHEZMOI), the script
// runs exactly `chezmoi update --force`, passes its output through to the log,
// exits with chezmoi's own status, writes ~/.cron/logs/chezmoi.FAILED (one
// entry, replaced, never appended) on any non-zero status -- chezmoi missing
// and chezmoi killed by a signal included -- and removes it on success, where
// it also touches ~/.cron/logs/chezmoi.ok. With a stub network wait
// (WAIT_FOR_NETWORK): status 1 skips the run with exit 0 and never touches an
// existing marker; it writes a marker that does not say "update failed" only
// when chezmoi.ok is missing or over 24 hours old; any other status (2, 126,
// 127) runs chezmoi as before; an empty WAIT_FOR_NETWORK runs
// ~/.cron/wait-for-network.sh. It holds under dash and under bash --posix
// (macOS /bin/sh is bash in POSIX mode). The agent's rendered command, run as written, produces that log. With
// the real chezmoi: the deployed script is mode 0755; the agent-load step runs
// after ~/.cron/chezmoi-update.sh and the agent plist are written, so a newly
// loaded agent never points at a missing script; and a `chezmoi update` that
// rewrites the script while the script is running does not corrupt the running
// copy. It says nothing about a real `git pull` or the real launchd.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, chmodSync, rmSync, statSync, copyFileSync, cpSync, readdirSync, utimesSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testShells } from '../roles/shells.mjs'

const ROOT = new URL('../../', import.meta.url)
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8')
const SCRIPT = new URL('dot_cron/executable_chezmoi-update.sh', ROOT).pathname
// Only system dirs, so no real chezmoi can answer in place of the stub.
const SYS_PATH = '/usr/bin:/bin'

const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0
const zskip = has('zsh') ? false : 'zsh not installed (see the run command at the top)'
const cskip = has('chezmoi') ? false : 'chezmoi not installed (see the run command at the top)'
const bskip = has('bash') ? false : 'bash not installed'

// dash is Debian's /bin/sh; macOS /bin/sh is bash in POSIX mode.
const SHELLS = [
  { name: 'sh', argv: ['sh'], skip: false },
  { name: 'bash --posix', argv: ['bash', '--posix'], skip: bskip },
]

const STUB =
  '#!/bin/sh\n' +
  'echo "chezmoi $*" >> "$CALLS"\n' +
  'echo "stub stdout"\n' +
  'echo "stub stderr" >&2\n' +
  'if [ -n "${STUB_SIGNAL:-}" ]; then kill -"$STUB_SIGNAL" $$; fi\n' +
  'exit "${STUB_CHEZMOI_RC:-0}"\n'

// A fresh HOME and stub bin dir. `stub` puts a stub chezmoi on PATH.
function sandbox({ stub = true, homeName = 'home' } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'chezmoi-update-'))
  const home = join(base, homeName)
  const bin = join(base, 'bin')
  mkdirSync(home, { recursive: true })
  mkdirSync(bin)
  const stubPath = join(base, 'stub-chezmoi')
  writeFileSync(stubPath, STUB)
  chmodSync(stubPath, 0o755)
  if (stub) {
    copyFileSync(stubPath, join(bin, 'chezmoi'))
    chmodSync(join(bin, 'chezmoi'), 0o755)
  }
  // The network wait, stubbed: exits STUB_WAIT_RC (default 0, network up).
  const wait = join(base, 'wait-for-network')
  writeFileSync(wait, '#!/bin/sh\nexit "${STUB_WAIT_RC:-0}"\n')
  chmodSync(wait, 0o755)
  const calls = join(base, 'calls')
  writeFileSync(calls, '')
  const logs = join(home, '.cron', 'logs')
  const marker = join(logs, 'chezmoi.FAILED')
  return {
    base,
    home,
    bin,
    logs,
    marker,
    stamp: join(logs, 'chezmoi.ok'),
    stubPath,
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    env: (env = {}) => ({ HOME: home, PATH: `${bin}:${SYS_PATH}`, CALLS: calls, WAIT_FOR_NETWORK: wait, ...env }),
    run(env = {}, shell = SHELLS[0]) {
      // Built from scratch so the host's CHEZMOI etc. never leak in.
      return spawnSync(shell.argv[0], [...shell.argv.slice(1), SCRIPT], { encoding: 'utf8', env: this.env(env) })
    },
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  }
}

function withSandbox(opts, fn) {
  const sb = sandbox(opts)
  try {
    return fn(sb)
  } finally {
    sb.cleanup()
  }
}

function assertFailed(sb, r, rc, why = `exit ${rc}`) {
  assert.equal(r.status, rc, r.stdout + r.stderr)
  assert.match(r.stdout, new RegExp(`^chezmoi-update: FAILED: ${why}$`, 'm'))
  assert.doesNotMatch(r.stdout, /chezmoi-update: ok/)
  assert.ok(existsSync(sb.marker), 'no chezmoi.FAILED marker written')
  const m = readFileSync(sb.marker, 'utf8')
  assert.match(
    m,
    new RegExp(
      `^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} chezmoi update failed: ${why} ` +
        `\\(see ~/\\.cron/logs/chezmoi\\.log, then run 'chezmoi update'\\)\\n$`,
    ),
  )
  return m
}

// --- chezmoi-update.sh: behavior, under each /bin/sh flavor ------------------

for (const shell of SHELLS) {
  const t = (name, fn) => test(`[${shell.name}] ${name}`, { skip: shell.skip }, fn)

  t('success: runs exactly `chezmoi update --force` once, exits 0, prints ok, leaves no marker', () =>
    withSandbox({}, (sb) => {
      const r = sb.run({}, shell)
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.deepEqual(sb.calls(), ['chezmoi update --force'])
      assert.match(r.stdout, /^chezmoi-update: ok$/m)
      assert.equal(existsSync(sb.marker), false)
      // Nothing else created under HOME on success: only the success stamp.
      assert.deepEqual(readdirSync(sb.logs), ['chezmoi.ok'])
    }))

  t("chezmoi's stdout and stderr pass through (the cron log is the only record)", () =>
    withSandbox({}, (sb) => {
      const r = sb.run({ STUB_CHEZMOI_RC: '1' }, shell)
      assert.match(r.stdout, /^stub stdout$/m)
      assert.match(r.stderr, /^stub stderr$/m)
    }))

  t('success removes a marker left by an earlier failure', () =>
    withSandbox({}, (sb) => {
      mkdirSync(sb.logs, { recursive: true })
      writeFileSync(sb.marker, 'old failure\n')
      writeFileSync(join(sb.logs, 'cf.FAILED'), 'cf is broken\n')
      const r = sb.run({}, shell)
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.equal(existsSync(sb.marker), false)
      // Only its own marker: another job's marker stays.
      assert.equal(readFileSync(join(sb.logs, 'cf.FAILED'), 'utf8'), 'cf is broken\n')
    }))

  t('failure exit 1: exits 1, creates the logs dir and a marker that says what to do', () =>
    withSandbox({}, (sb) => {
      const r = sb.run({ STUB_CHEZMOI_RC: '1' }, shell)
      assertFailed(sb, r, 1)
      assert.deepEqual(sb.calls(), ['chezmoi update --force'])
    }))

  t("a non-1 status is passed through as the script's own exit code and named in the marker", () =>
    withSandbox({}, (sb) => {
      assertFailed(sb, sb.run({ STUB_CHEZMOI_RC: '3' }, shell), 3)
    }))

  t('chezmoi not on PATH: exit 127 with a marker (cron PATH drift is the likely cause)', () =>
    withSandbox({ stub: false }, (sb) => {
      const r = sb.run({}, shell)
      assertFailed(sb, r, 127)
    }))

  t('chezmoi killed by a signal (e.g. an OOM or hung-run kill): non-zero exit with a marker', () =>
    withSandbox({}, (sb) => {
      const r = sb.run({ STUB_SIGNAL: 'KILL' }, shell)
      // 128 + SIGKILL(9).
      assertFailed(sb, r, 137, 'exit 137, killed, maybe at the 3-hour limit')
    }))

  t('repeated failures replace the marker, they never append to it', () =>
    withSandbox({}, (sb) => {
      for (let i = 0; i < 3; i++) sb.run({ STUB_CHEZMOI_RC: String(i + 1) }, shell)
      const m = readFileSync(sb.marker, 'utf8')
      assert.equal(m.trimEnd().split('\n').length, 1, m)
      assert.match(m, /exit 3 /)
    }))

  t('CHEZMOI overrides the command; an empty CHEZMOI falls back to chezmoi on PATH', () =>
    withSandbox({ stub: false }, (sb) => {
      let r = sb.run({ CHEZMOI: sb.stubPath }, shell)
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.deepEqual(sb.calls(), ['chezmoi update --force'])
      // Empty CHEZMOI with no chezmoi on PATH: must try `chezmoi`, not run "".
      r = sb.run({ CHEZMOI: '' }, shell)
      assertFailed(sb, r, 127)
      assert.doesNotMatch(r.stderr, /: : not found|permission denied/i, r.stderr)
    }))

  t('HOME with spaces and non-ASCII: marker lands in that HOME', () =>
    withSandbox({ homeName: 'Ränd all ☁️' }, (sb) => {
      const r = sb.run({ STUB_CHEZMOI_RC: '1' }, shell)
      assertFailed(sb, r, 1)
      assert.ok(sb.marker.includes('Ränd all ☁️'))
    }))

  // --- network wait (WAIT_FOR_NETWORK) ----------------------------------------

  t('success touches the chezmoi.ok stamp; a failure does not', () =>
    withSandbox({}, (sb) => {
      assertFailed(sb, sb.run({ STUB_CHEZMOI_RC: '1' }, shell), 1)
      assert.equal(existsSync(sb.stamp), false)
      const before = Date.now()
      assert.equal(sb.run({}, shell).status, 0)
      assert.ok(statSync(sb.stamp).mtimeMs >= before - 2000, 'stamp not fresh')
    }))

  t('network down (wait exits 1), fresh stamp: exit 0, logs the skip, chezmoi never runs, no marker', () =>
    withSandbox({}, (sb) => {
      setStamp(sb, 23 * 60)
      const r = sb.run({ STUB_WAIT_RC: '1' }, shell)
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.equal(r.stdout, 'chezmoi-update: network not up; skipped\n')
      assert.deepEqual(sb.calls(), [])
      assert.equal(existsSync(sb.marker), false)
    }))

  for (const [name, age] of [['fresh stamp', 60], ['missing stamp', null], ['stale stamp', 25 * 60]]) {
    t(`network down, ${name}: an existing marker stays byte for byte`, () =>
      withSandbox({}, (sb) => {
        if (age !== null) setStamp(sb, age)
        mkdirSync(sb.logs, { recursive: true })
        writeFileSync(sb.marker, 'old failure\n')
        const r = sb.run({ STUB_WAIT_RC: '1' }, shell)
        assert.equal(r.status, 0, r.stdout + r.stderr)
        assert.equal(readFileSync(sb.marker, 'utf8'), 'old failure\n')
      }))
  }

  for (const [name, age] of [['missing stamp', null], ['stamp 24h1m old', 24 * 60 + 1]]) {
    t(`network down, ${name}: writes the no-success marker (not "update failed"), still exits 0`, () =>
      withSandbox({}, (sb) => {
        if (age !== null) setStamp(sb, age)
        const r = sb.run({ STUB_WAIT_RC: '1' }, shell)
        assert.equal(r.status, 0, r.stdout + r.stderr)
        assert.deepEqual(sb.calls(), [])
        assertBackstop(sb)
      }))
  }

  t('network down, stamp 23h55m old: no marker', () =>
    withSandbox({}, (sb) => {
      setStamp(sb, 24 * 60 - 5)
      sb.run({ STUB_WAIT_RC: '1' }, shell)
      assert.equal(existsSync(sb.marker), false)
    }))

  t('a skip never touches the stamp', () =>
    withSandbox({}, (sb) => {
      setStamp(sb, 60)
      const mtime = statSync(sb.stamp).mtimeMs
      sb.run({ STUB_WAIT_RC: '1' }, shell)
      assert.equal(statSync(sb.stamp).mtimeMs, mtime)
    }))

  t('wait exits 2 (cannot evaluate): chezmoi runs as before', () =>
    withSandbox({}, (sb) => {
      const r = sb.run({ STUB_WAIT_RC: '2' }, shell)
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.deepEqual(sb.calls(), ['chezmoi update --force'])
      assert.doesNotMatch(r.stdout, /skipped/)
    }))

  t('wait missing (127) or not executable (126): chezmoi runs as before, failures still mark', () =>
    withSandbox({}, (sb) => {
      let r = sb.run({ WAIT_FOR_NETWORK: join(sb.base, 'no-such-wait') }, shell)
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.deepEqual(sb.calls(), ['chezmoi update --force'])
      const noexec = join(sb.base, 'noexec-wait')
      writeFileSync(noexec, '#!/bin/sh\nexit 1\n')
      chmodSync(noexec, 0o644)
      r = sb.run({ WAIT_FOR_NETWORK: noexec, STUB_CHEZMOI_RC: '1' }, shell)
      assertFailed(sb, r, 1)
      assert.equal(sb.calls().length, 2)
    }))

  t('empty WAIT_FOR_NETWORK runs ~/.cron/wait-for-network.sh', () =>
    withSandbox({}, (sb) => {
      mkdirSync(join(sb.home, '.cron'), { recursive: true })
      const deployed = join(sb.home, '.cron', 'wait-for-network.sh')
      writeFileSync(deployed, '#!/bin/sh\nexit 1\n')
      chmodSync(deployed, 0o755)
      const r = sb.run({ WAIT_FOR_NETWORK: '' }, shell)
      assert.match(r.stdout, /network not up; skipped/)
      assert.deepEqual(sb.calls(), [])
    }))

  t('skip -> success -> skip: the backstop marker clears on success and does not come back', () =>
    withSandbox({}, (sb) => {
      sb.run({ STUB_WAIT_RC: '1' }, shell)
      assertBackstop(sb)
      assert.equal(sb.run({}, shell).status, 0)
      assert.equal(existsSync(sb.marker), false)
      assert.equal(sb.run({ STUB_WAIT_RC: '1' }, shell).status, 0)
      assert.equal(existsSync(sb.marker), false)
    }))
}

// Sets the stamp's mtime to `minutes` ago.
function setStamp(sb, minutes) {
  mkdirSync(sb.logs, { recursive: true })
  writeFileSync(sb.stamp, '')
  const t = (Date.now() - minutes * 60_000) / 1000
  utimesSync(sb.stamp, t, t)
}

function assertBackstop(sb) {
  assert.ok(existsSync(sb.marker), 'no backstop marker written')
  const m = readFileSync(sb.marker, 'utf8')
  assert.match(
    m,
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} chezmoi: network check failed and no successful run in 24 hours \(see ~\/\.cron\/logs\/chezmoi\.log\)\n$/,
  )
  assert.doesNotMatch(m, /update failed/)
}

test('chezmoi-update.sh: POSIX sh shebang, parses under sh -n and bash --posix -n', () => {
  assert.match(read('dot_cron/executable_chezmoi-update.sh'), /^#!\/bin\/sh\n/)
  for (const shell of SHELLS) {
    if (shell.skip) continue
    const r = spawnSync(shell.argv[0], [...shell.argv.slice(1), '-n', SCRIPT], { encoding: 'utf8' })
    assert.equal(r.status, 0, `${shell.name}: ${r.stderr}`)
  }
})

test('a hung chezmoi is stopped at the time limit, and the marker says so', () =>
  withSandbox({}, (sb) => {
    // The real timeout with a short limit; one chezmoi obeys the first signal, one ignores it.
    writeFileSync(join(sb.bin, 'gtimeout'), '#!/bin/sh\necho "$1 $2 $3" >> "$CALLS"\nshift 3\nexec timeout -k 0.3 0.3 "$@"\n')
    chmodSync(join(sb.bin, 'gtimeout'), 0o755)
    const stuck = join(sb.base, 'stuck')
    for (const [trap, rc, why] of [['', 124, 'stopped at the 3-hour limit'], ["trap '' TERM", 137, 'killed, maybe at the 3-hour limit']]) {
      writeFileSync(stuck, `#!/bin/sh\n${trap}\nwhile :; do sleep 1; done\n`)
      chmodSync(stuck, 0o755)
      const r = sb.run({ CHEZMOI: stuck })
      assert.equal(r.status, rc, r.stdout + r.stderr)
      assert.ok(readFileSync(sb.marker, 'utf8').includes(`chezmoi update failed: exit ${rc}, ${why} (see`))
    }
    assert.deepEqual(sb.calls(), ['-k 30 5m', '-k 30 3h', '-k 30 5m', '-k 30 3h'])
  }))

// --- dot_zshrc failure banner -------------------------------------------------

const zshrcLine = read('dot_zshrc')
  .split('\n')
  .find((l) => l.includes('.FAILED') && !l.trimStart().startsWith('#'))

function banner(home) {
  // -f: no startup files, so only the extracted line runs.
  return spawnSync('zsh', ['-f', '-c', zshrcLine], { encoding: 'utf8', env: { HOME: home, PATH: SYS_PATH } })
}

test('end to end: a failed run shows a red banner line, the next good run clears it', { skip: zskip }, () =>
  withSandbox({}, (sb) => {
    sb.run({ STUB_CHEZMOI_RC: '1' })
    const shown = banner(sb.home)
    assert.equal(shown.status, 0, shown.stderr)
    assert.match(
      shown.stdout,
      /^\x1b\[31mcron: \d{4}-\d{2}-\d{2} \d{2}:\d{2} chezmoi update failed: exit 1 \(see ~\/\.cron\/logs\/chezmoi\.log, then run 'chezmoi update'\)\x1b\[0m\n$/,
    )
    sb.run()
    assert.equal(banner(sb.home).stdout, '')
  }))

test('end to end: the no-success marker from a skipped run shows in the banner', { skip: zskip }, () =>
  withSandbox({}, (sb) => {
    sb.run({ STUB_WAIT_RC: '1' })
    assert.match(banner(sb.home).stdout, /cron: .* chezmoi: network check failed and no successful run in 24 hours/)
  }))

// --- Wiring -------------------------------------------------------------------

const AGENTS = 'private_Library/LaunchAgents'
const AGENT = `${AGENTS}/com.rdegges.chezmoi.plist.tmpl`
const agentCommands = readdirSync(new URL(`${AGENTS}/`, ROOT))
  .map(f => renderAgent(`${AGENTS}/${f}`).ProgramArguments[2])

// The agent as launchd reads it: rendered by chezmoi, parsed by Python's plistlib.
function renderAgent(file = AGENT) {
  const home = mkdtempSync(join(tmpdir(), 'chezmoi-agent-'))
  try {
    const xml = spawnSync('chezmoi', ['--source', ROOT.pathname, '--destination', home, 'execute-template'], {
      encoding: 'utf8',
      input: read(file),
      env: { PATH: process.env.PATH, HOME: home },
    })
    assert.equal(xml.status, 0, xml.stderr)
    const json = spawnSync('python3', ['-c', 'import plistlib,sys,json; json.dump(plistlib.loads(sys.stdin.buffer.read()), sys.stdout)'], {
      encoding: 'utf8',
      input: xml.stdout,
    })
    assert.equal(json.status, 0, json.stderr)
    return JSON.parse(json.stdout)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

test('launchd: one hourly :15 agent runs ~/.cron/chezmoi-update.sh and logs to chezmoi.log', { skip: cskip }, () => {
  assert.equal(agentCommands.filter((c) => c.includes('chezmoi-update.sh')).length, 1, agentCommands.join('\n'))
  const p = renderAgent()
  assert.equal(p.Label, 'com.rdegges.chezmoi')
  assert.deepEqual(p.StartCalendarInterval, [{ Minute: 15 }])
  assert.deepEqual(p.ProgramArguments.slice(0, 2), ['/bin/sh', '-c'])
  assert.match(p.ProgramArguments[2], /^\{ date; \$HOME\/\.cron\/chezmoi-update\.sh; \} > \$HOME\/\.cron\/logs\/chezmoi\.log 2>&1$/)
})

test('launchd: no agent still runs a bare `chezmoi update` that bypasses the marker', () => {
  assert.equal(agentCommands.length, readdirSync(new URL(`${AGENTS}/`, ROOT)).length, 'one command per agent')
  const bare = agentCommands.filter((c) => /\bchezmoi (update|apply)\b/.test(c))
  assert.deepEqual(bare, [])
})

test('launchd: the chezmoi agent comment names the marker the script really writes', () => {
  const comment = read(AGENT).match(/^\{\{- \/\*([\s\S]*?)\*\/ -\}\}/)[1]
  assert.match(comment, /~\/\.cron\/logs\/chezmoi\.FAILED/)
  assert.doesNotMatch(comment, /notification/i, comment)
})

for (const shell of SHELLS) {
  test(`[${shell.name}] the agent's command, run as written, logs a date, chezmoi output, and the result`, { skip: cskip || shell.skip }, () =>
    withSandbox({}, (sb) => {
      // launchd runs ProgramArguments directly: /bin/sh -c <command>.
      const command = renderAgent().ProgramArguments[2]
      mkdirSync(join(sb.home, '.cron'), { recursive: true })
      mkdirSync(sb.logs, { recursive: true })
      const deployed = join(sb.home, '.cron', 'chezmoi-update.sh')
      copyFileSync(SCRIPT, deployed)
      chmodSync(deployed, 0o755)
      const log = join(sb.logs, 'chezmoi.log')
      const runJob = (env) =>
        spawnSync(shell.argv[0], [...shell.argv.slice(1), '-c', command], { encoding: 'utf8', env: sb.env(env) })

      let r = runJob({ STUB_CHEZMOI_RC: '2' })
      assert.equal(r.stdout + r.stderr, '', 'everything should go to the log')
      let l = readFileSync(log, 'utf8')
      assert.match(l, /^\S.*\d{2}:\d{2}:\d{2}.*\n/, 'first line is `date` output')
      assert.match(l, /^stub stdout$/m)
      assert.match(l, /^stub stderr$/m)
      assert.match(l, /^chezmoi-update: FAILED: exit 2$/m)
      assert.ok(existsSync(sb.marker))

      r = runJob({})
      l = readFileSync(log, 'utf8')
      assert.match(l, /^chezmoi-update: ok$/m)
      assert.doesNotMatch(l, /FAILED/, 'log is truncated each run, not appended')
      assert.equal(existsSync(sb.marker), false)
    }))
}

// --- Real chezmoi: deploy, ordering, self-rewrite -------------------------------

// A minimal chezmoi source + config in a scratch dir. Never touches the real HOME.
function chezmoiSandbox() {
  const sb = sandbox({ stub: false })
  const src = join(sb.base, 'src')
  mkdirSync(join(src, 'dot_cron'), { recursive: true })
  copyFileSync(SCRIPT, join(src, 'dot_cron', 'executable_chezmoi-update.sh'))
  cpSync(new URL('.chezmoitemplates/', ROOT), join(src, '.chezmoitemplates'), { recursive: true })
  mkdirSync(join(src, AGENTS), { recursive: true })
  copyFileSync(new URL(AGENT, ROOT), join(src, AGENT))
  const cfg = join(sb.base, 'chezmoi.toml')
  writeFileSync(cfg, '')
  const cz = ['--source', src, '--destination', sb.home, '--config', cfg, '--no-tty']
  const realPath = process.env.PATH
  sb.src = src
  sb.apply = (env = {}) =>
    spawnSync('chezmoi', [...cz, 'apply', '--force'], { encoding: 'utf8', env: { ...sb.env(), PATH: realPath, ...env } })
  sb.cz = cz
  return sb
}

test('chezmoi apply deploys ~/.cron/chezmoi-update.sh as an executable the agent can run directly', { skip: cskip }, () => {
  const sb = chezmoiSandbox()
  try {
    const r = sb.apply()
    assert.equal(r.status, 0, r.stderr)
    const deployed = join(sb.home, '.cron', 'chezmoi-update.sh')
    assert.equal(statSync(deployed).mode & 0o111, 0o111, 'not executable by the agent')
    assert.equal(readFileSync(deployed, 'utf8'), readFileSync(SCRIPT, 'utf8'))
  } finally {
    sb.cleanup()
  }
})

test('ordering: the agent-load step runs after ~/.cron/chezmoi-update.sh and the agent plist are written', { skip: cskip }, () => {
  // Same target name as run_onchange_after_load-launch-agents.sh.tmpl (that one
  // is darwin-only, so it renders empty here): chezmoi runs after_ scripts once
  // every file is written. If that ever flips, a newly loaded agent would point
  // at a script that does not exist yet, and the job would fail with no marker.
  const sb = chezmoiSandbox()
  try {
    const probe = join(sb.base, 'probe')
    writeFileSync(
      join(sb.src, 'run_onchange_after_load-launch-agents.sh'),
      '#!/bin/sh\n' +
        `{ test -x "$HOME/.cron/chezmoi-update.sh" && echo script=yes || echo script=no;\n` +
        `  test -f "$HOME/Library/LaunchAgents/com.rdegges.chezmoi.plist" && echo plist=yes || echo plist=no; } > "${probe}"\n`,
    )
    const r = sb.apply()
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(probe, 'utf8'), 'script=yes\nplist=yes\n')
  } finally {
    sb.cleanup()
  }
})

for (const shell of SHELLS) {
  test(
    `[${shell.name}] self-rewrite: a chezmoi update that replaces the running script does not corrupt the run`,
    { skip: cskip || shell.skip },
    () => {
      // The cron job runs ~/.cron/chezmoi-update.sh, and the `chezmoi update`
      // inside it may rewrite that same file. bash reads a script as it goes,
      // so an in-place rewrite would make it run bytes of the new version from
      // the old offset. chezmoi must replace the file (new inode), not rewrite it.
      const sb = chezmoiSandbox()
      try {
        assert.equal(sb.apply().status, 0)
        const deployed = join(sb.home, '.cron', 'chezmoi-update.sh')
        const inodeBefore = statSync(deployed).ino
        // v2: a long new header shifts every offset, and a different ok line.
        const v2 =
          '#!/bin/sh\n' +
          '# padding\n'.repeat(200) +
          'echo "V2 RAN: should not run in this process"\nexit 42\n'
        const wrapper = join(sb.base, 'chezmoi-wrapper')
        writeFileSync(
          wrapper,
          '#!/bin/sh\n' +
            `cp "${join(sb.base, 'v2')}" "${join(sb.src, 'dot_cron', 'executable_chezmoi-update.sh')}"\n` +
            `exec chezmoi ${sb.cz.map((a) => `'${a}'`).join(' ')} apply --force\n`,
        )
        chmodSync(wrapper, 0o755)
        writeFileSync(join(sb.base, 'v2'), v2)
        const r = spawnSync(shell.argv[0], [...shell.argv.slice(1), deployed], {
          encoding: 'utf8',
          env: { ...sb.env({ CHEZMOI: wrapper }), PATH: process.env.PATH },
        })
        assert.equal(readFileSync(deployed, 'utf8'), v2, 'the apply did not land')
        assert.equal(r.status, 0, r.stdout + r.stderr)
        assert.match(r.stdout, /^chezmoi-update: ok$/m)
        assert.doesNotMatch(r.stdout + r.stderr, /V2 RAN|padding|not found/)
        assert.notEqual(statSync(deployed).ino, inodeBefore, 'file was rewritten in place')
      } finally {
        sb.cleanup()
      }
    },
  )
}

// An invalid argument must never fall back to legacy's credentialed update.
for (const args of [['legacy'], ['services', 'extra'], ['agent', 'extra'], [''], ['Services']]) {
  testShells(`role argument ${JSON.stringify(args)} is rejected with a marker and no chezmoi call`, (t, sh) =>
    withSandbox({}, (sb) => {
      for (const wait of ['0', '1']) {
        const r = spawnSync(sh, [SCRIPT, ...args], { encoding: 'utf8', env: sb.env({ STUB_WAIT_RC: wait }) })
        assert.notEqual(r.status, 0, r.stdout + r.stderr)
        assert.match(r.stdout, /invalid role argument/)
        assert.ok(existsSync(sb.marker), 'no chezmoi.FAILED marker written')
        rmSync(sb.marker)
        assert.deepEqual(sb.calls(), [])
      }
    }), 'sh')
}

test('services without the enable file fails closed and never falls back to chezmoi update', () =>
  withSandbox({}, (sb) => {
    const r = spawnSync('sh', [SCRIPT, 'services'], { encoding: 'utf8', env: sb.env() })
    assert.notEqual(r.status, 0, r.stdout + r.stderr)
    assert.match(readFileSync(sb.marker, 'utf8'), /^services pull\/apply failed: exit \d+/)
    assert.deepEqual(sb.calls(), [])
  }))

// The network wait moved into a function that each valid branch calls. For the
// legacy (no argument) and the services and agent runs, it must still run once
// and before anything else: a network-down run is a quiet skip, never a pull
// failure from the enable-file check. An invalid argument never waits.
function recordWait(sb) {
  const wait = join(sb.base, 'recording-wait')
  writeFileSync(wait, '#!/bin/sh\necho wait >> "$CALLS"\nexit "${STUB_WAIT_RC:-0}"\n')
  chmodSync(wait, 0o755)
  return wait
}

for (const shell of SHELLS) {
  const t = (name, fn) => test(`[${shell.name}] ${name}`, { skip: shell.skip }, fn)
  const run = (sb, args, env) =>
    spawnSync(shell.argv[0], [...shell.argv.slice(1), SCRIPT, ...args], { encoding: 'utf8', env: sb.env({ WAIT_FOR_NETWORK: recordWait(sb), ...env }) })

  t('legacy: the network wait runs once, before chezmoi update', () =>
    withSandbox({}, (sb) => {
      const r = run(sb, [], {})
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.deepEqual(sb.calls(), ['wait', 'chezmoi update --force'])
    }))

  for (const role of ['services', 'agent']) {
    t(`${role}: network down, fresh stamp: quiet skip before the enable-file check, no marker`, () =>
      withSandbox({}, (sb) => {
        setStamp(sb, 60)
        const r = run(sb, [role], { STUB_WAIT_RC: '1' })
        assert.equal(r.status, 0, r.stdout + r.stderr)
        assert.equal(r.stdout, 'chezmoi-update: network not up; skipped\n')
        assert.deepEqual(sb.calls(), ['wait'])
        assert.equal(existsSync(sb.marker), false)
      }))

    t(`${role}: network down, no success in 24 hours: the backstop marker, not a pull failure`, () =>
      withSandbox({}, (sb) => {
        const r = run(sb, [role], { STUB_WAIT_RC: '1' })
        assert.equal(r.status, 0, r.stdout + r.stderr)
        assert.deepEqual(sb.calls(), ['wait'])
        assertBackstop(sb)
      }))

    t(`${role}: network down keeps an existing pull-failure marker byte for byte`, () =>
      withSandbox({}, (sb) => {
        mkdirSync(sb.logs, { recursive: true })
        writeFileSync(sb.marker, `${role} pull/apply failed: exit 1 (see ~/.cron/logs/chezmoi.log)\n`)
        const before = readFileSync(sb.marker)
        assert.equal(run(sb, [role], { STUB_WAIT_RC: '1' }).status, 0)
        assert.deepEqual(readFileSync(sb.marker), before)
      }))

    t(`${role}: wait cannot evaluate (2): the pull still runs and fails closed without the enable file`, () =>
      withSandbox({}, (sb) => {
        const r = run(sb, [role], { STUB_WAIT_RC: '2' })
        assert.notEqual(r.status, 0, r.stdout + r.stderr)
        assert.equal(readFileSync(sb.marker, 'utf8'), `${role} pull/apply failed: exit ${r.status} (see ~/.cron/logs/chezmoi.log)\n`)
        assert.deepEqual(sb.calls(), ['wait'])
      }))
  }

  for (const args of [['legacy'], ['agent', 'extra'], ['']]) {
    t(`invalid argument ${JSON.stringify(args)} never runs the network wait`, () =>
      withSandbox({}, (sb) => {
        const r = run(sb, args, { STUB_WAIT_RC: '1' })
        assert.notEqual(r.status, 0, r.stdout + r.stderr)
        assert.deepEqual(sb.calls(), [])
      }))
  }
}

test('agent without the enable file fails closed and never falls back to chezmoi update', () =>
  withSandbox({}, (sb) => {
    const r = spawnSync('sh', [SCRIPT, 'agent'], { encoding: 'utf8', env: sb.env() })
    assert.notEqual(r.status, 0, r.stdout + r.stderr)
    assert.match(readFileSync(sb.marker, 'utf8'), /^agent pull\/apply failed: exit \d+/)
    assert.deepEqual(sb.calls(), [])
  }))
