// Behavior of the Cloudflare CLI updater (dot_cron/executable_cf-update.sh),
// its failure banner in dot_zshrc, and the wiring that runs it (launchd agent,
// run_onchange_after_install-cloudflare-cli.sh.tmpl).
//
// Run from the repo root (zsh is needed for the banner tests; without it they
// skip):
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'apt-get update -qq && apt-get install -y -qq zsh >/dev/null && node --test tests/cron/'
//
// What a pass proves: with stub npm/asdf/cf on a PATH that has no real ones,
// the script calls `npm install --global <spec>` then `asdf reshim nodejs` then
// `cf --version`; writes ~/.cron/logs/cf.FAILED (one entry, replaced, never
// appended) on each failure step and removes it on success, where it also
// touches ~/.cron/logs/cf.ok. With a stub network wait (WAIT_FOR_NETWORK):
// status 1 skips the run with exit 0 and never touches an existing marker; it
// writes a marker that does not say "update failed" only when cf.ok is missing
// or over 72 hours old; any other status (2, 126, 127) runs the update as
// before; an empty WAIT_FOR_NETWORK runs ~/.cron/wait-for-network.sh. The
// zshrc loop prints every marker literally, minus its control characters, and nothing when there are none. It says nothing
// about the real npm registry, macOS /bin/sh (bash in POSIX mode; this runs
// under Debian dash), or launchd itself; those were checked by hand in the gate run.
// tests/cron/launch-agents.test.mjs proves the agent renders to this command.

import { render } from '../roles/render.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, chmodSync, rmSync, readdirSync, statSync, utimesSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('../../', import.meta.url)
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8')
const SCRIPT = new URL('dot_cron/executable_cf-update.sh', ROOT).pathname
// Only system dirs: the node image has a real npm in /usr/local/bin.
const SYS_PATH = '/usr/bin:/bin'

const STUBS = {
  npm: '#!/bin/sh\necho "npm $*" >> "$CALLS"\nexit "${STUB_NPM_RC:-0}"\n',
  asdf: '#!/bin/sh\necho "asdf $*" >> "$CALLS"\nexit 0\n',
  cf:
    '#!/bin/sh\necho "cf $*" >> "$CALLS"\n' +
    'if [ "${STUB_CF_RC:-0}" != 0 ]; then echo "${STUB_CF_ERR:-boom}" >&2; exit "$STUB_CF_RC"; fi\n' +
    'printf "%s\\n" "${STUB_CF_OUT:-cf 9.9.9}"\n',
}

// A fresh HOME and stub bin dir. `stubs` picks which tools exist on PATH.
function sandbox({ stubs = ['npm', 'asdf', 'cf'], homeName = 'home' } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'cf-update-'))
  const home = join(base, homeName)
  const bin = join(base, 'bin')
  mkdirSync(home, { recursive: true })
  mkdirSync(bin)
  for (const s of stubs) {
    writeFileSync(join(bin, s), STUBS[s])
    chmodSync(join(bin, s), 0o755)
  }
  // The network wait, stubbed: exits STUB_WAIT_RC (default 0, network up).
  const wait = join(base, 'wait-for-network')
  writeFileSync(wait, '#!/bin/sh\nexit "${STUB_WAIT_RC:-0}"\n')
  chmodSync(wait, 0o755)
  const calls = join(base, 'calls')
  writeFileSync(calls, '')
  const logs = join(home, '.cron', 'logs')
  const marker = join(logs, 'cf.FAILED')
  return {
    base,
    home,
    logs,
    marker,
    stamp: join(logs, 'cf.ok'),
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    // shell: the shell and its options; macOS runs these scripts with /bin/sh.
    run: (env = {}, { shell = ['sh'] } = {}) =>
      spawnSync(shell[0], [...shell.slice(1), SCRIPT], {
        encoding: 'utf8',
        // Built from scratch so the host's CF_UPDATE_PACKAGE etc. never leak in.
        env: { HOME: home, PATH: `${bin}:${SYS_PATH}`, CALLS: calls, WAIT_FOR_NETWORK: wait, ...env },
      }),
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

// --- cf-update.sh: success path ---------------------------------------------

test('success: installs cf@latest, reshims, checks cf, exits 0, leaves no marker', () =>
  withSandbox({}, (sb) => {
    const r = sb.run({ STUB_CF_OUT: 'cf · v1.2.3' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.calls(), ['npm install --global cf@latest', 'asdf reshim nodejs', 'cf --version'])
    assert.match(r.stdout, /^cf-update: ok: cf · v1\.2\.3$/m)
    assert.equal(existsSync(sb.marker), false)
  }))

test('success removes a marker left by an earlier failure', () =>
  withSandbox({}, (sb) => {
    mkdirSync(join(sb.home, '.cron', 'logs'), { recursive: true })
    writeFileSync(sb.marker, 'old failure\n')
    const r = sb.run()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(existsSync(sb.marker), false)
  }))

test('a hung step is stopped at the time limit and writes the marker', () =>
  withSandbox({}, (sb) => {
    const bin = join(sb.base, 'bin', 'gtimeout')
    writeFileSync(bin, '#!/bin/sh\nshift 3\ncase "$*" in "$HANG"*) exit 124 ;; esac\nexec "$@"\n')
    chmodSync(bin, 0o755)
    for (const HANG of ['npm install', 'asdf reshim', 'cf --version']) {
      const r = sb.run({ HANG })
      assert.equal(r.status, 1, HANG)
      const marker = readFileSync(sb.marker, 'utf8')
      assert.ok(marker.includes('cf update failed: ' + HANG), marker)
      assert.match(marker, /exit 124/)
      assert.equal(existsSync(sb.stamp), false)
    }
    // A stuck network check does not stop the job from trying.
    assert.equal(sb.run({ HANG: join(sb.base, 'wait-for-network') }).status, 0)
  }))

test('a child of cf that outlives the time limit does not hold up the job', () =>
  withSandbox({}, (sb) => {
    const exe = (name, text) => { writeFileSync(join(sb.base, 'bin', name), text); chmodSync(join(sb.base, 'bin', name), 0o755) }
    exe('gtimeout', '#!/bin/sh\nshift 3\nexec timeout -k 0.3 0.3 "$@"\n')
    exe('cf', "#!/bin/sh\n(trap '' TERM; for i in 1 2 3 4 5 6 7 8 9 10 11 12; do sleep 1; done) &\nwait\n")
    const start = Date.now()
    const r = sb.run()
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.ok(Date.now() - start < 8000, 'the job waited for the child')
    assert.match(readFileSync(sb.marker, 'utf8'), /cf update failed: cf --version: .*exit 124/)
  }))

test('CF_UPDATE_PACKAGE overrides the npm spec', () =>
  withSandbox({}, (sb) => {
    const r = sb.run({ CF_UPDATE_PACKAGE: 'cf@1.0.0-beta.1' })
    assert.equal(r.status, 0)
    assert.equal(sb.calls()[0], 'npm install --global cf@1.0.0-beta.1')
  }))

test('an empty CF_UPDATE_PACKAGE falls back to cf@latest (never `npm install --global ""`)', () =>
  withSandbox({}, (sb) => {
    sb.run({ CF_UPDATE_PACKAGE: '' })
    assert.equal(sb.calls()[0], 'npm install --global cf@latest')
  }))

test('no asdf on PATH: still succeeds, skips the reshim', () =>
  withSandbox({ stubs: ['npm', 'cf'] }, (sb) => {
    const r = sb.run()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.calls(), ['npm install --global cf@latest', 'cf --version'])
  }))

// --- cf-update.sh: failure paths --------------------------------------------

function assertFailed(sb, r, reason) {
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /cf-update: FAILED: /)
  assert.ok(existsSync(sb.marker), 'no cf.FAILED marker written')
  const m = readFileSync(sb.marker, 'utf8')
  assert.match(m, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} cf update failed: /)
  assert.match(m, reason)
  assert.match(m, /see ~\/\.cron\/logs\/cf\.log/)
  return m
}

test('npm missing: exit 1, marker says so (logs dir created), nothing else runs', () =>
  withSandbox({ stubs: ['asdf', 'cf'] }, (sb) => {
    const r = sb.run()
    assertFailed(sb, r, /npm not found on PATH/)
    assert.deepEqual(sb.calls(), [])
  }))

test('npm install fails: exit 1, marker names the spec, no reshim or cf check', () =>
  withSandbox({}, (sb) => {
    const r = sb.run({ STUB_NPM_RC: '1', CF_UPDATE_PACKAGE: 'cf-no-such-pkg@0' })
    assertFailed(sb, r, /npm install --global cf-no-such-pkg@0/)
    assert.deepEqual(sb.calls(), ['npm install --global cf-no-such-pkg@0'])
  }))

test('cf --version fails after install: exit 1, marker carries cf stderr', () =>
  withSandbox({}, (sb) => {
    const r = sb.run({ STUB_CF_RC: '127', STUB_CF_ERR: 'dyld: missing symbol' })
    assertFailed(sb, r, /cf --version: dyld: missing symbol/)
  }))

test('cf missing after install (bin not linked): exit 1 with a marker', () =>
  withSandbox({ stubs: ['npm', 'asdf'] }, (sb) => {
    const r = sb.run()
    assertFailed(sb, r, /cf --version: /)
  }))

test('repeated failures replace the marker, they never append to it', () =>
  withSandbox({}, (sb) => {
    for (let i = 0; i < 3; i++) sb.run({ STUB_NPM_RC: '1' })
    const m = readFileSync(sb.marker, 'utf8')
    assert.equal(m.trimEnd().split('\n').length, 1, m)
  }))

test('HOME with spaces and non-ASCII: marker lands in that HOME', () =>
  withSandbox({ homeName: 'Ränd all ☁️' }, (sb) => {
    const r = sb.run({ STUB_NPM_RC: '1' })
    assertFailed(sb, r, /npm install/)
    assert.ok(sb.marker.includes('Ränd all ☁️'))
  }))

// --- cf-update.sh: network wait (WAIT_FOR_NETWORK) ---------------------------------------------------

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
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} cf: network check failed and no successful run in 72 hours \(see ~\/\.cron\/logs\/cf\.log\)\n$/,
  )
  assert.doesNotMatch(m, /update failed/)
}

test('success touches the cf.ok stamp; a failure does not', () =>
  withSandbox({}, (sb) => {
    assert.equal(sb.run({ STUB_NPM_RC: '1' }).status, 1)
    assert.equal(existsSync(sb.stamp), false)
    const before = Date.now()
    assert.equal(sb.run().status, 0)
    assert.ok(statSync(sb.stamp).mtimeMs >= before - 2000, 'stamp not fresh')
  }))

test('network down (wait exits 1), fresh stamp: exit 0, logs the skip, nothing runs, no marker', () =>
  withSandbox({}, (sb) => {
    setStamp(sb, 71 * 60)
    const r = sb.run({ STUB_WAIT_RC: '1' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.stdout, 'cf-update: network not up; skipped\n')
    assert.deepEqual(sb.calls(), [])
    assert.equal(existsSync(sb.marker), false)
  }))

for (const [name, age] of [['fresh stamp', 60], ['missing stamp', null], ['stale stamp', 73 * 60]]) {
  test(`network down, ${name}: an existing marker stays byte for byte`, () =>
    withSandbox({}, (sb) => {
      if (age !== null) setStamp(sb, age)
      mkdirSync(sb.logs, { recursive: true })
      writeFileSync(sb.marker, 'old failure\n')
      const r = sb.run({ STUB_WAIT_RC: '1' })
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.equal(readFileSync(sb.marker, 'utf8'), 'old failure\n')
    }))
}

for (const [name, age] of [['missing stamp', null], ['stamp 72h1m old', 72 * 60 + 1]]) {
  test(`network down, ${name}: writes the no-success marker (not "update failed"), still exits 0`, () =>
    withSandbox({}, (sb) => {
      if (age !== null) setStamp(sb, age)
      const r = sb.run({ STUB_WAIT_RC: '1' })
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.deepEqual(sb.calls(), [])
      assertBackstop(sb)
    }))
}

test('network down, stamp 71h55m old: no marker; the skip never touches the stamp', () =>
  withSandbox({}, (sb) => {
    setStamp(sb, 72 * 60 - 5)
    const mtime = statSync(sb.stamp).mtimeMs
    sb.run({ STUB_WAIT_RC: '1' })
    assert.equal(existsSync(sb.marker), false)
    assert.equal(statSync(sb.stamp).mtimeMs, mtime)
  }))

test('wait exits 2 (cannot evaluate): the update runs as before', () =>
  withSandbox({}, (sb) => {
    const r = sb.run({ STUB_WAIT_RC: '2' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(sb.calls()[0], 'npm install --global cf@latest')
    assert.doesNotMatch(r.stdout, /skipped/)
  }))

test('wait missing (127) or not executable (126): the update runs as before, failures still mark', () =>
  withSandbox({}, (sb) => {
    let r = sb.run({ WAIT_FOR_NETWORK: join(sb.base, 'no-such-wait') })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(sb.calls()[0], 'npm install --global cf@latest')
    const noexec = join(sb.base, 'noexec-wait')
    writeFileSync(noexec, '#!/bin/sh\nexit 1\n')
    chmodSync(noexec, 0o644)
    r = sb.run({ WAIT_FOR_NETWORK: noexec, STUB_NPM_RC: '1' })
    assertFailed(sb, r, /npm install/)
  }))

test('empty WAIT_FOR_NETWORK runs ~/.cron/wait-for-network.sh', () =>
  withSandbox({}, (sb) => {
    mkdirSync(join(sb.home, '.cron'), { recursive: true })
    const deployed = join(sb.home, '.cron', 'wait-for-network.sh')
    writeFileSync(deployed, '#!/bin/sh\nexit 1\n')
    chmodSync(deployed, 0o755)
    const r = sb.run({ WAIT_FOR_NETWORK: '' })
    assert.match(r.stdout, /network not up; skipped/)
    assert.deepEqual(sb.calls(), [])
  }))

test('skip -> success -> skip: the backstop marker clears on success and does not come back', () =>
  withSandbox({}, (sb) => {
    sb.run({ STUB_WAIT_RC: '1' })
    assertBackstop(sb)
    assert.equal(sb.run().status, 0)
    assert.equal(existsSync(sb.marker), false)
    assert.equal(sb.run({ STUB_WAIT_RC: '1' }).status, 0)
    assert.equal(existsSync(sb.marker), false)
  }))

// --- dot_zshrc failure banner -----------------------------------------------

const zshrcLine = read('dot_zshrc')
  .split('\n')
  .find((l) => l.includes('.FAILED') && !l.trimStart().startsWith('#'))
const hasZsh = spawnSync('sh', ['-c', 'command -v zsh'], { encoding: 'utf8' }).status === 0
const zskip = hasZsh ? false : 'zsh not installed (see the run command at the top)'

function banner(home) {
  // -f: no startup files, so only the extracted line runs.
  return spawnSync('zsh', ['-f', '-c', zshrcLine], { encoding: 'utf8', env: { HOME: home, PATH: SYS_PATH } })
}

test('zshrc has exactly one failure-banner loop over ~/.cron/logs/*.FAILED with a null glob', () => {
  const lines = read('dot_zshrc')
    .split('\n')
    .filter((l) => l.includes('*.FAILED') && !l.trimStart().startsWith('#'))
  assert.equal(lines.length, 1, lines.join('\n'))
  assert.match(lines[0], /~\/\.cron\/logs\/\*\.FAILED\(N\)/)
})

test('banner: prints nothing and exits 0 when ~/.cron/logs is missing or has no markers', { skip: zskip }, () =>
  withSandbox({}, (sb) => {
    let r = banner(sb.home)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout + r.stderr, '')
    mkdirSync(join(sb.home, '.cron', 'logs'), { recursive: true })
    writeFileSync(join(sb.home, '.cron', 'logs', 'cf.log'), 'ok\n')
    r = banner(sb.home)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout + r.stderr, '')
  }))

test('banner: one red line per marker, content printed literally (no expansion)', { skip: zskip }, () =>
  withSandbox({}, (sb) => {
    const logs = join(sb.home, '.cron', 'logs')
    mkdirSync(logs, { recursive: true })
    const hostile = 'x $(touch PWNED) `id` %F \\e[0m -n ☁️'
    writeFileSync(join(logs, 'cf.FAILED'), hostile + '\n')
    writeFileSync(join(logs, 'other.FAILED'), 'other failed\n')
    const r = spawnSync('zsh', ['-f', '-c', zshrcLine], {
      encoding: 'utf8',
      cwd: sb.home,
      env: { HOME: sb.home, PATH: SYS_PATH },
    })
    assert.equal(r.status, 0, r.stderr)
    const lines = r.stdout.split('\n').filter(Boolean)
    assert.equal(lines.length, 2, r.stdout)
    assert.ok(lines.includes(`\x1b[31mcron: ${hostile}\x1b[0m`), JSON.stringify(lines))
    assert.ok(lines.includes('\x1b[31mcron: other failed\x1b[0m'), JSON.stringify(lines))
    assert.equal(existsSync(join(sb.home, 'PWNED')), false, 'marker content was executed')
  }))

test('end to end: a failed run shows in the banner, the next good run clears it', { skip: zskip }, () =>
  withSandbox({}, (sb) => {
    sb.run({ STUB_NPM_RC: '1' })
    assert.match(banner(sb.home).stdout, /cron: .* cf update failed: npm install --global cf@latest/)
    sb.run()
    assert.equal(banner(sb.home).stdout, '')
  }))

// --- Wiring ------------------------------------------------------------------

const onchange = read('run_onchange_after_install-cloudflare-cli.sh.tmpl')

test('launchd: no agent of its own; the daily update job runs ~/.cron/cf-update.sh and logs to cf.log', () => {
  const dir = new URL('private_Library/LaunchAgents/', ROOT)
  const users = readdirSync(dir).filter((f) => readFileSync(new URL(f, dir), 'utf8').includes('cf-update.sh'))
  assert.deepEqual(users, [])
  const update = read('dot_cron/executable_update.sh')
  assert.match(update, /^for job in cf; do$/m)
  assert.match(update, /^        \{ date; "\$HOME\/\.cron\/\$job-update\.sh"; \} > "\$logs\/\$job\.log" 2>&1 < \/dev\/null$/m)
})

test('launchd: PATH puts the asdf shims first so npm and cf resolve to the pinned Node', () => {
  const path = read('.chezmoitemplates/launchagent.plist').match(/<key>PATH<\/key>\n\t*<string>(.*)<\/string>/)
  assert.ok(path, 'no PATH entry')
  assert.equal(path[1].split(':')[0], '{{ .home | html }}/.asdf/shims')
})

test('run_onchange: after_ script, re-runs on Node pin or script change, execs the cron script', () => {
  const hook = 'run_onchange_after_install-cloudflare-cli.sh.tmpl'
  assert.match(render(hook), /^#!\/bin\/bash\n/)
  assert.equal(render(hook, { chezmoi: { os: 'linux' } }), '')
  assert.equal(render(hook, { role: 'services' }), '')
  assert.match(onchange, /\{\{ include "dot_tool-versions" \| sha256sum \}\}/)
  assert.match(onchange, /\{\{ include "dot_cron\/executable_cf-update\.sh" \| sha256sum \}\}/)
  assert.match(onchange, /^WAIT_FOR_NETWORK=true exec "\$HOME\/\.cron\/cf-update\.sh"$/m)
  // Every included source file must exist, or chezmoi apply errors out.
  for (const [, f] of onchange.matchAll(/include "([^"]+)"/g)) {
    assert.ok(existsSync(new URL(f, ROOT)), `include target ${f} missing`)
  }
})

test('cf-update.sh: POSIX sh shebang, parses under sh -n', () => {
  assert.match(read('dot_cron/executable_cf-update.sh'), /^#!\/bin\/sh\n/)
  const r = spawnSync('sh', ['-n', SCRIPT], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
})

// --- Untrusted text in the marker and the log (printf, one marker line) ---------------
//
// `cf --version` output and error text reach the FAILED marker and the log.
// dash and macOS /bin/sh (bash 3.2 built strict-POSIX, so xpg_echo is on) expand
// backslash escapes in `echo`, so a \c in that text cut the marker short, and
// multi-line or colored output made it several lines. Debian's `bash --posix`
// leaves xpg_echo off; -O xpg_echo makes it behave like macOS /bin/sh.

const SHELLS = [['sh', ['sh']], ['bash --posix -O xpg_echo', ['bash', '--posix', '-O', 'xpg_echo']]]
// A `cf --version` that fails with many lines, color codes, backslashes, a
// tab, a carriage return, non-ASCII text, and more than 300 characters.
const HOSTILE = 'dyld: \\c cut \\n here %s\n\x1b[31mred\x1b[0m\ttab\r\n☁ ' + 'x'.repeat(400)
// The marker text the script must write for a reason: one line, printable ASCII,
// at most 300 characters (oneline() in dot_cron/lib/text.sh, for these inputs).
const clean = (s) => s.replace(/[\n\t\r]/g, ' ').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[^\x20-\x7e]/g, '').slice(0, 300)
const printfStub = (stub) => {
  const out = stub.replace('echo "${STUB_CF_ERR:-boom}" >&2', 'printf \'%s\\n\' "${STUB_CF_ERR:-boom}" >&2')
  assert.notEqual(out, stub, 'stub patch did not apply')
  return out
}

for (const [name, shell] of SHELLS) {
  test(`[${name}] a hostile \`cf --version\` error: the marker is one printable-ASCII line, cut at 300, with the text literal`, () =>
    withSandbox({}, (sb) => {
      writeFileSync(join(sb.base, 'bin', 'cf'), printfStub(STUBS.cf))
      const r = sb.run({ STUB_CF_RC: '1', STUB_CF_ERR: HOSTILE }, { shell })
      assert.equal(r.status, 1, r.stdout + r.stderr)
      const m = readFileSync(sb.marker, 'utf8')
      assert.match(m, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} /)
      assert.equal(m.slice(17), `cf update failed: ${clean(`cf --version: ${HOSTILE}`)} (see ~/.cron/logs/cf.log)\n`)
      assert.ok(m.includes('dyld: \\c cut \\n here %s red tab  '), JSON.stringify(m))
      // The log keeps the whole text, literally.
      assert.ok(r.stdout.includes('cf-update: FAILED: cf --version: dyld: \\c cut \\n here %s\n'), JSON.stringify(r.stdout))
    }))

  test(`[${name}] a backslash in the \`cf --version\` output reaches the ok log line literally`, () =>
    withSandbox({}, (sb) => {
      const r = sb.run({ STUB_CF_OUT: 'cf 9.9.9 \\c tail \\n end' }, { shell })
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.ok(r.stdout.endsWith('cf-update: ok: cf 9.9.9 \\c tail \\n end\n'), JSON.stringify(r.stdout))
    }))
}

// --- Tester additions: marker edges the hostile-text tests above leave open -----------
//
// Raw bytes a CLI can print that a JS string in the env cannot carry (invalid
// UTF-8, an OSC title, a private-mode CSI, BEL), the 300-character boundary, a
// failure step other than `cf --version`, the banner end to end, and macOS
// tr in a UTF-8 locale.

// A cf whose `--version` fails with raw bytes on stderr: invalid UTF-8 (\377),
// an OSC window title ending in BEL, a private-mode CSI (\e[?25l), and a valid
// multi-byte character.
const RAW_CF = "#!/bin/sh\nprintf 'a\\377b\\033]0;title\\007c\\033[?25ld\\342\\230\\201e\\n' >&2\nexit 1\n"
const reasonOf = (m) => m.slice(17).replace(/^cf update failed: /, '').replace(/ \(see ~\/\.cron\/logs\/cf\.log\)\n$/, '')

for (const [name, shell] of SHELLS) {
  test(`[${name}] raw bytes from \`cf --version\` (invalid UTF-8, OSC, private CSI, BEL): the marker is one printable-ASCII line`, () =>
    withSandbox({}, (sb) => {
      writeFileSync(join(sb.base, 'bin', 'cf'), RAW_CF)
      const r = sb.run({}, { shell })
      assert.equal(r.status, 1, r.stdout + r.stderr)
      const m = readFileSync(sb.marker, 'latin1')
      assert.match(m, /^[\x20-\x7e]*\n$/, JSON.stringify(m))
      assert.match(m, / cf update failed: cf --version: ab.*cde \(see ~\/\.cron\/logs\/cf\.log\)\n$/, JSON.stringify(m))
      assert.ok(!m.includes('[?25l'), `private-mode CSI left in the marker: ${JSON.stringify(m)}`)
    }))

  test(`[${name}] a backslash in CF_UPDATE_PACKAGE: the npm-install marker is literal and complete`, () =>
    withSandbox({}, (sb) => {
      const r = sb.run({ STUB_NPM_RC: '1', CF_UPDATE_PACKAGE: 'cf@1 \\c cut' }, { shell })
      assert.equal(r.status, 1, r.stdout + r.stderr)
      const m = readFileSync(sb.marker, 'utf8')
      assert.equal(m.slice(17), 'cf update failed: npm install --global cf@1 \\c cut: exit 1 (see ~/.cron/logs/cf.log)\n')
      assert.ok(r.stdout.includes('cf-update: FAILED: npm install --global cf@1 \\c cut: exit 1\n'), JSON.stringify(r.stdout))
    }))
}

test('marker reason: exactly 300 characters is kept whole; 301 is cut to 300, and the log pointer stays', () => {
  const prefix = 'cf --version: '
  for (const [len, want] of [[300, 300], [301, 300], [299, 299]]) {
    withSandbox({}, (sb) => {
      const err = 'y'.repeat(len - prefix.length - 1) + 'Z'
      writeFileSync(join(sb.base, 'bin', 'cf'), printfStub(STUBS.cf))
      const r = sb.run({ STUB_CF_RC: '1', STUB_CF_ERR: err })
      assert.equal(r.status, 1, r.stdout + r.stderr)
      const m = readFileSync(sb.marker, 'utf8')
      assert.match(m, / \(see ~\/\.cron\/logs\/cf\.log\)\n$/, JSON.stringify(m))
      const reason = reasonOf(m)
      assert.equal(reason.length, want, `input ${len}: ${JSON.stringify(reason)}`)
      assert.equal(reason, (prefix + err).slice(0, 300))
    })
  }
})

test('end to end: a hostile `cf --version` failure shows as exactly one banner line; the next good run clears it', { skip: zskip }, () =>
  withSandbox({}, (sb) => {
    writeFileSync(join(sb.base, 'bin', 'cf'), printfStub(STUBS.cf))
    sb.run({ STUB_CF_RC: '1', STUB_CF_ERR: HOSTILE })
    const out = banner(sb.home).stdout
    assert.equal(out.split('\n').filter(Boolean).length, 1, JSON.stringify(out))
    assert.match(out, /^\x1b\[31mcron: \d{4}-\d{2}-\d{2} \d{2}:\d{2} cf update failed: cf --version: dyld: \\c cut/)
    sb.run()
    assert.equal(banner(sb.home).stdout, '')
  }))

// macOS tr (BSD) in a UTF-8 locale stops at the first invalid byte with
// "tr: Illegal byte sequence" and exit 1 (measured on the gate host:
// printf 'a\377b' | LANG=en_US.UTF-8 tr '\n' ' ' prints "a"). GNU tr in this
// image is byte-based, so this wrapper does what BSD tr does: under a UTF-8
// locale, on input that is not valid UTF-8, it passes on the valid prefix and
// fails. Cron and launchd run with no LANG; `chezmoi apply` from a shell (the
// run_onchange install) inherits LANG=en_US.UTF-8.
const BSD_TR =
  '#!/bin/sh\n' +
  'case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in *[Uu][Tt][Ff]-8*|*[Uu][Tt][Ff]8*) ;; *) exec /usr/bin/tr "$@" ;; esac\n' +
  't=$(mktemp); cat > "$t"\n' +
  'if iconv -f UTF-8 -t UTF-8 "$t" >/dev/null 2>&1; then /usr/bin/tr "$@" < "$t"; rc=$?; rm -f "$t"; exit $rc; fi\n' +
  'iconv -f UTF-8 -t UTF-8 "$t" 2>/dev/null | /usr/bin/tr "$@"; rm -f "$t"\n' +
  'echo "tr: Illegal byte sequence" >&2; exit 1\n'

test('macOS tr under LANG=en_US.UTF-8: an invalid byte in `cf --version` output does not cut the marker reason short', () =>
  withSandbox({}, (sb) => {
    writeFileSync(join(sb.base, 'bin', 'cf'), "#!/bin/sh\nprintf 'cf: bad \\377 byte, then the real error: EACCES\\n' >&2\nexit 1\n")
    writeFileSync(join(sb.base, 'bin', 'tr'), BSD_TR)
    chmodSync(join(sb.base, 'bin', 'tr'), 0o755)
    const r = sb.run({ LANG: 'en_US.UTF-8' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    const reason = reasonOf(readFileSync(sb.marker, 'latin1'))
    assert.equal(reason, 'cf --version: cf: bad  byte, then the real error: EACCES')
  }))
