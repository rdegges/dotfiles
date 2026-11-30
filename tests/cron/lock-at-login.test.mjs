import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { render, source } from '../roles/render.mjs'

const missing = 'The domain/default pair of (/Library/Preferences/com.apple.loginwindow, autoLoginUser) does not exist'
function fixture(t, data) {
  const home = mkdtempSync(join(tmpdir(), 'aqua-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  const stub = (name, body) => writeFileSync(join(bin, name), '#!/bin/bash\nprintf "%s\\n" "' + name + ' $*" >> "$HOME/calls"\n' + body, { mode: 0o755 })
  stub('defaults', 'if [[ $1 == -currentHost ]]; then echo 300; exit 0; fi\nif [[ $PROBE == timeout ]]; then exec sleep 20; fi\nprintf "%s\\n" "$PROBE"; exit "$PROBE_RC"')
  stub('sysadminctl', 'printf "%s\\n" "$POLICY"')
  stub('pmset', 'exit 0')
  stub('plutil', 'exec python3 -c \'import plistlib,sys; plistlib.load(open(sys.argv[1],"rb"))\' "$2"')
  stub('launchctl', [
    'case $1 in', ' print-disabled) printf \'disabled services = {\\n%s\\n}\\n\' "$DISABLED";;',
    ' print) [[ $2 == gui/*/* ]] || exit 0; [[ -f $HOME/loaded ]] || exit 113;;',
    ' bootstrap) [[ -z $BROKEN ]] || exit 8; touch "$HOME/loaded"; "$HOME/.cron/lock-at-login.sh";;',
    ' bootout) rm "$HOME/loaded";;', ' *) exit 2;;', 'esac',
  ].join('\n'))
  const script = render('run_before_00-session-policy.sh.tmpl', data, home)
    .replaceAll(/\/usr\/(s?bin)\/(defaults|sysadminctl|pmset)/g, (_, path, name) => join(bin, name))
  const run = (extra = {}, input = script) => spawnSync('bash', [], {
    input, encoding: 'utf8', env: { PATH: bin + ':' + process.env.PATH, HOME: home, PROBE: missing, PROBE_RC: '1', POLICY: 'screenLock delay is immediate', ...extra },
  })
  return { home, run, calls: () => readFileSync(join(home, 'calls'), 'utf8') }
}

test('the installed Aqua job runs once at login; an unchanged apply does not sleep the desktop', t => {
  const { run, calls, home } = fixture(t, { role: 'services' })
  for (let i = 0; i < 2; i++) {
    const r = run()
    assert.equal(r.status, 0, r.stderr)
  }
  assert.equal(calls().match(/pmset displaysleepnow/g)?.length, 1)
  assert.equal(calls().match(/launchctl bootstrap/g)?.length, 1)
  assert.doesNotMatch(calls(), /autoLoginUser/)
  assert.match(calls(), /-currentHost write com.apple.screensaver idleTime -int 300/)
  const plist = JSON.parse(execFileSync('python3', ['-c', 'import sys,json,plistlib; print(json.dumps(plistlib.load(open(sys.argv[1],"rb"))))',
    join(home, 'Library/LaunchAgents/com.rdegges.lock-at-login.plist')]))
  assert.deepEqual(Object.keys(plist).sort(), ['Label', 'LimitLoadToSessionType', 'ProgramArguments', 'RunAtLoad'])
  assert.equal(plist.RunAtLoad, true)
  assert.equal(plist.LimitLoadToSessionType, 'Aqua')
  assert.deepEqual(plist.ProgramArguments, [join(home, '.cron/lock-at-login.sh')])
})

for (const [name, probe, rc, locks] of [['on', 'rdegges', 0, true], ['off', missing, 1, false],
  ['timestamped off', '2026-11-29 12:34:00.000 defaults[42:315] \n' + missing, 1, false],
  ['wrong exit', missing, 2, true], ['unrecognized', '', 1, true], ['contradiction', 'cannot read\n' + missing, 1, true],
  ['timeout', 'timeout', 1, true]]) {
  test('legacy login probe: ' + name, t => {
    const { run, calls, home } = fixture(t, {})
    assert.equal(run().status, 0)
    const r = run({ PROBE: probe, PROBE_RC: String(rc) }, 'exec "$HOME/.cron/lock-at-login.sh"')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(existsSync(join(home, 'loaded')))
    assert.equal(calls().includes('pmset displaysleepnow'), locks)
  })
}
for (const extra of [{ DISABLED: '"com.rdegges.lock-at-login" => disabled' }, { DISABLED: 'unexpected output' }, { BROKEN: '1' }, { POLICY: 'unknown' }]) {
  test('failed commissioning leaves a marker ' + JSON.stringify(extra), t => {
    const { run, home, calls } = fixture(t, { role: 'services' })
    assert.notEqual(run(extra).status, 0)
    assert.ok(existsSync(join(home, '.cron/logs/session-policy.FAILED')))
    if (extra.POLICY) assert.match(calls(), /pmset displaysleepnow/)
  })
}
test('agent checks for a stale guard; invalid roles install protection and fail', t => {
  const agent = fixture(t, { role: 'agent' })
  assert.equal(agent.run().status, 0)
  writeFileSync(join(agent.home, 'loaded'), '')
  assert.notEqual(agent.run().status, 0)
  const bad = fixture(t, { role: false })
  assert.match(bad.run().stderr, /invalid data.role/)
  assert.ok(existsSync(join(bad.home, 'loaded')))
  assert.match(bad.calls(), /pmset displaysleepnow/)
})
test('a missing pmset marks a failed login', t => {
  const { run, home } = fixture(t, { role: 'services' })
  assert.equal(run().status, 0)
  rmSync(join(home, 'bin/pmset'))
  assert.notEqual(run().status, 0)
  assert.ok(existsSync(join(home, '.cron/logs/lock-at-login.FAILED')))
})

for (const [saved, flags, key] of [
  ['work = false\nrole = "agnt"', '', 'role'],
  ['work = false\nrole = { name = "agent" }', '', 'role'],
  ['work = true', ' --promptChoice role=agent', 'work'],
]) {
  test('rejected init --apply installs the guard before other work for ' + saved, t => {
    const { home, run } = fixture(t, { role: 'agnt' })
    const src = join(home, 'src')
    cpSync(join(source, '.chezmoitemplates'), join(src, '.chezmoitemplates'), { recursive: true })
    const read = name => readFileSync(join(source, name), 'utf8')
    const hook = 'run_before_00-session-policy.sh.tmpl'
    writeFileSync(join(src, hook), read(hook))
    writeFileSync(join(src, '.chezmoi.toml.tmpl'), read('.chezmoi.toml.tmpl').replaceAll('eq .chezmoi.os "darwin"', 'eq .chezmoi.os "linux"'))
    const lock = '.chezmoitemplates/lock-at-login.sh'
    writeFileSync(join(src, lock), read(lock).replaceAll(/\/usr\/(s?bin)\/(defaults|sysadminctl|pmset)/g, (_, path, name) => join(home, 'bin', name)))
    writeFileSync(join(src, 'run_after_forbidden.sh'), '#!/bin/sh\ntouch "$HOME/forbidden"\n')
    mkdirSync(join(home, '.config/chezmoi'), { recursive: true })
    writeFileSync(join(home, '.config/chezmoi/chezmoi.toml'), '[data]\n' + saved + '\n')
    const cmd = 'chezmoi -S "$HOME/src" -D "$HOME" --no-tty --override-data \'{"chezmoi":{"os":"darwin"}}\' init'
    for (const args of ['', ' --apply']) {
      const r = run({}, cmd + args + flags)
      assert.notEqual(r.status, 0)
      assert.ok(r.stderr.includes('invalid data.' + key), r.stderr)
      assert.equal(existsSync(join(home, 'loaded')), Boolean(args))
      assert.equal(existsSync(join(home, 'forbidden')), false)
    }
  })
}
