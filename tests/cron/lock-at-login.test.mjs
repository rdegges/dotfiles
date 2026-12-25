import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testShells } from '../roles/shells.mjs'
import { render, source } from '../roles/render.mjs'

const missing = 'The domain/default pair of (/Library/Preferences/com.apple.loginwindow, autoLoginUser) does not exist'
const missingKey = "Error: Could not find key 'autoLoginUser' in domain 'com.apple.loginwindow'."
const immediate = '2026-11-29 20:47:00.318 sysadminctl[51040:6484650] screenLock delay is immediate'
const lockOff = '2026-11-29 02:05:07.658 sysadminctl[19436:333509] screenLock is off'
// Verbatim macOS 27 output of launchctl print-disabled gui/$(id -u).
const printDisabled = `
	disabled services = {
		"com.adguard.safari.AdGuard.login-helper" => enabled
		"com.docker.helper" => enabled
		"com.apple.ManagedClientAgent.enrollagent" => disabled
		"TC3Q7MAJXF.com.adguard.safari.AdGuard.Helper" => enabled
		"com.ollama.ollama" => enabled
		"com.apple.Siri.agent" => enabled
		"com.1password.1password-launcher" => enabled
		"io.tailscale.ipn.macos.login-item-helper" => enabled
		"ai.perplexity.perplexityd" => enabled
		"com.apple.FolderActionsDispatcher" => disabled
		"com.apple.appleseed.seedusaged.postinstall" => disabled
		"com.apple.ScriptMenuApp" => disabled
		"2BUA8C4S2C.com.1password.browser-helper" => enabled
		"com.logi.cp-dev-mgr" => enabled
		"com.raycast.macos.updater" => enabled
	}
`
const withOverride = value => printDisabled.replace('\t}\n', '\t\t"com.rdegges.lock-at-login" => ' + value + '\n\t}\n')

function fixture(t, data, bash) {
  const home = mkdtempSync(join(tmpdir(), 'aqua-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  const interpreter = join(bin, 'bash')
  symlinkSync(bash === 'bash' ? '/bin/bash' : bash, interpreter)
  const useShell = text => text.replaceAll('#!/bin/bash', '#!' + interpreter)
  const stub = (name, body) => writeFileSync(join(bin, name), '#!/bin/bash\nprintf "%s\\n" "' + name + ' $*" >> "$HOME/calls"\n' + body, { mode: 0o755 })
  stub('defaults', [
    'if [[ $1 == -currentHost ]]; then',
    '  [[ $2 == write ]] && exit 0',
    '  echo 300; exit "${IDLE_READ_RC:-0}"',
    'fi',
    'if [[ $PROBE == timeout ]]; then exec sleep 20; fi',
    'printf "%s\\n" "$PROBE"; exit "$PROBE_RC"',
  ].join('\n'))
  stub('sysadminctl', 'printf "%s\\n" "$POLICY"')
  stub('pmset', 'exit 0')
  if (process.platform === 'linux') stub('plutil', 'exec python3 -c \'import plistlib,sys; plistlib.load(open(sys.argv[1],"rb"))\' "$2"')
  stub('launchctl', [
    // NOGUI: no Aqua session (an SSH apply before anyone signs in at the console).
    '[[ -z $NOGUI ]] || { echo "Bad request." >&2; exit 125; }',
    'case $1 in', ' print-disabled) printf "%s" "$DISABLED"; exit "${DISABLED_RC:-0}";;',
    ' print) [[ $2 == gui/*/* ]] || exit 0;',
    '   if [[ -f $HOME/print-error ]]; then rm "$HOME/print-error"; exit 125; fi',
    '   [[ -f $HOME/loaded ]] || exit 113;;',
    ' bootstrap) [[ -z $BROKEN ]] || exit 8; touch "$HOME/loaded"; "$HOME/.cron/lock-at-login.sh";;',
    ' bootout) rm "$HOME/loaded";;', ' *) exit 2;;', 'esac',
  ].join('\n'))
  const script = useShell(render('run_before_00-session-policy.sh.tmpl', data, home))
    .replaceAll(/\/usr\/(s?bin)\/(defaults|sysadminctl|pmset)/g, (_, path, name) => join(bin, name))
  const run = (extra = {}, input = script) => spawnSync(bash, [], {
    input, encoding: 'utf8', env: { PATH: bin + ':' + process.env.PATH, HOME: home, PROBE: missingKey, PROBE_RC: '1', DISABLED: printDisabled, POLICY: immediate, ...extra },
  })
  return { home, run, script, useShell, calls: () => readFileSync(join(home, 'calls'), 'utf8') }
}

testShells('a handoff to Ansible stops apply before any login changes', (t, bash) => {
  const { home, run } = fixture(t, { role: 'services' }, bash)
  mkdirSync(join(home, '.cron'), { recursive: true })
  writeFileSync(join(home, '.cron/ansible-managed'), '')
  const result = run()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Ansible manages this Mac/)
  assert.equal(existsSync(join(home, '.cron/lock-at-login.sh')), false)
})

testShells('the first unexpected launchctl print status fails even if a retry would succeed', (t, bash) => {
  const { home, run, calls } = fixture(t, { role: 'services' }, bash)
  writeFileSync(join(home, 'loaded'), '')
  writeFileSync(join(home, 'print-error'), '')
  const r = run()
  assert.equal(r.status, 1, r.stderr)
  assert.ok(existsSync(join(home, '.cron/logs/session-policy.FAILED')))
  assert.equal(calls().match(/launchctl print gui\/\d+\/com\.rdegges\.lock-at-login/g)?.length, 1)
  assert.doesNotMatch(calls(), /idleTime|sysadminctl/)
})

testShells('the installed Aqua job runs once at login; an unchanged apply does not sleep the desktop', (t, bash) => {
  const { run, calls, home } = fixture(t, { role: 'services' }, bash)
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

const prefix = '2026-11-29 12:34:00.000 defaults[42:315] \n'
for (const [name, probe, rc, locks] of [['on', 'rdegges', 0, true], ['old missing key', missing, 1, false],
  ['missing key', missingKey, 1, false], ['timestamped old message', prefix + missing, 1, false],
  ['timestamped new message', prefix + missingKey, 1, false], ['missing key with rc 0', missingKey, 0, true],
  ['another key', missingKey.replace('autoLoginUser', 'DotfilesProbeMissingKey'), 1, true],
  ['wrong exit', missing, 2, true], ['unrecognized', '', 1, true], ['contradiction', 'cannot read\n' + missing, 1, true],
  ['timeout', 'timeout', 1, true]]) {
  testShells('legacy login probe: ' + name, (t, bash) => {
    const { run, calls, home } = fixture(t, {}, bash)
    assert.equal(run().status, 0)
    const r = run({ PROBE: probe, PROBE_RC: String(rc) }, 'exec "$HOME/.cron/lock-at-login.sh"')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(existsSync(join(home, 'loaded')))
    assert.equal(calls().includes('pmset displaysleepnow'), locks)
  })
}
for (const extra of [{ DISABLED_RC: '1' }, { IDLE_READ_RC: '1' }, { BROKEN: '1' }, { POLICY: 'unknown' }, { POLICY: immediate + '\n' + lockOff }]) {
  testShells('failed commissioning leaves a marker ' + JSON.stringify(extra), (t, bash) => {
    const { run, home, calls } = fixture(t, { role: 'services' }, bash)
    assert.notEqual(run(extra).status, 0)
    assert.ok(existsSync(join(home, '.cron/logs/session-policy.FAILED')))
    if (extra.POLICY) assert.match(calls(), /pmset displaysleepnow/)
  })
}
testShells('agent checks for a stale guard; invalid roles install protection and fail', (t, bash) => {
  const agent = fixture(t, { role: 'agent' }, bash)
  assert.equal(agent.run().status, 0)
  writeFileSync(join(agent.home, 'loaded'), '')
  assert.notEqual(agent.run().status, 0)
  const bad = fixture(t, { role: false }, bash)
  assert.match(bad.run().stderr, /invalid data.role/)
  assert.ok(existsSync(join(bad.home, 'loaded')))
  assert.match(bad.calls(), /pmset displaysleepnow/)
})
testShells('a missing pmset marks a failed login', (t, bash) => {
  const { run, home } = fixture(t, { role: 'services' }, bash)
  assert.equal(run().status, 0)
  rmSync(join(home, 'bin/pmset'))
  assert.notEqual(run().status, 0)
  assert.ok(existsSync(join(home, '.cron/logs/lock-at-login.FAILED')))
})

for (const [saved, flags, key] of [
  ['work = false\nrole = "agnt"', '', 'role'],
  ['work = false\nrole = { name = "agent" }', '', 'role'],
  ['work = true', ' --promptChoice role=services', 'work'],
]) {
  testShells('rejected init --apply installs the guard before other work for ' + saved, (t, bash) => {
    const { home, run, useShell } = fixture(t, { role: 'agnt' }, bash)
    const src = join(home, 'src')
    cpSync(join(source, '.chezmoitemplates'), join(src, '.chezmoitemplates'), { recursive: true })
    const read = name => readFileSync(join(source, name), 'utf8')
    const hook = 'run_before_00-session-policy.sh.tmpl'
    writeFileSync(join(src, hook), useShell(read(hook)))
    writeFileSync(join(src, '.chezmoi.toml.tmpl'), read('.chezmoi.toml.tmpl').replaceAll('eq .chezmoi.os "darwin"', `eq .chezmoi.os "${process.platform}"`))
    const lock = '.chezmoitemplates/lock-at-login.sh'
    writeFileSync(join(src, lock), useShell(read(lock)).replaceAll(/\/usr\/(s?bin)\/(defaults|sysadminctl|pmset)/g, (_, path, name) => join(home, 'bin', name)))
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

// Existing legacy Macs never re-ran init, so their config has no role key.
for (const data of [{}, { role: 'legacy' }]) {
  testShells('legacy apply with automatic login off never sleeps the display or queries the lock policy ' + JSON.stringify(data), (t, bash) => {
    const { run, calls, home } = fixture(t, data, bash)
    for (let i = 0; i < 2; i++) assert.equal(run().status, 0)
    assert.equal(calls().match(/launchctl bootstrap/g)?.length, 1)
    assert.doesNotMatch(calls(), /pmset displaysleepnow|sysadminctl|-currentHost/)
    assert.equal(existsSync(join(home, '.cron/logs/session-policy.FAILED')), false)
  })
}

// README: "For a legacy Mac with automatic login, set an immediate password challenge".
testShells('legacy apply with automatic login on fails closed until the password is required immediately', (t, bash) => {
  const { run, calls, home } = fixture(t, {}, bash)
  const on = { PROBE: 'rdegges', PROBE_RC: '0' }
  const r = run({ ...on, POLICY: lockOff })
  assert.notEqual(r.status, 0)
  assert.ok(existsSync(join(home, '.cron/logs/session-policy.FAILED')))
  assert.ok(existsSync(join(home, '.cron/logs/lock-at-login.FAILED')))
  writeFileSync(join(home, 'calls'), '')
  assert.equal(run(on).status, 0)
  assert.doesNotMatch(calls(), /pmset displaysleepnow/, 'a passing --check must not sleep the display')
  assert.equal(existsSync(join(home, '.cron/logs/session-policy.FAILED')), false)
})

testShells('apply restores a tampered lock script and reloads a changed plist', (t, bash) => {
  const { run, calls, home } = fixture(t, { role: 'services' }, bash)
  assert.equal(run().status, 0)
  const script = join(home, '.cron/lock-at-login.sh')
  const plist = join(home, 'Library/LaunchAgents/com.rdegges.lock-at-login.plist')
  const [goodScript, goodPlist] = [readFileSync(script, 'utf8'), readFileSync(plist, 'utf8')]
  writeFileSync(script, '#!/bin/bash\nexit 0\n')
  writeFileSync(plist, goodPlist.replace('<true/>', '<false/>'))
  writeFileSync(join(home, 'calls'), '')
  assert.equal(run().status, 0)
  assert.equal(readFileSync(script, 'utf8'), goodScript)
  assert.equal(readFileSync(plist, 'utf8'), goodPlist)
  assert.match(calls(), /launchctl bootout gui\/\d+\/com\.rdegges\.lock-at-login\nlaunchctl bootstrap/)
  // No stray staging files are left beside the installed copies.
  assert.deepEqual(readdirSync(join(home, '.cron')).filter(f => f.startsWith('.lock')), [])
  assert.deepEqual(readdirSync(join(home, 'Library/LaunchAgents')).filter(f => f.startsWith('.lock')), [])
})

for (const [override, ok] of [['enabled', true], ['false', true], ['disabled', false], ['true', false]]) {
  testShells('an existing "' + override + '" launchd override ' + (ok ? 'permits' : 'blocks') + ' the guard', (t, bash) => {
    const { run, home } = fixture(t, { role: 'services' }, bash)
    const r = run({ DISABLED: withOverride(override) })
    assert.equal(r.status === 0, ok, r.stderr)
    assert.equal(existsSync(join(home, 'loaded')), ok)
  })
}

testShells('agent refuses a stale lock script left from another role', (t, bash) => {
  const { run, home } = fixture(t, { role: 'agent' }, bash)
  mkdirSync(join(home, '.cron'), { recursive: true })
  writeFileSync(join(home, '.cron/lock-at-login.sh'), '')
  assert.notEqual(run().status, 0)
  assert.ok(existsSync(join(home, '.cron/logs/session-policy.FAILED')))
  assert.equal(existsSync(join(home, 'loaded')), false)
})

testShells('a trailing login item associations block does not block the guard', (t, bash) => {
  const { run, home } = fixture(t, { role: 'services' }, bash)
  const otherBlock = '\n\tlogin item associations = {\n\t\t"com.rdegges.lock-at-login" => disabled\n\t}\n'
  const r = run({ DISABLED: printDisabled + otherBlock })
  assert.equal(r.status, 0, r.stderr)
  assert.ok(existsSync(join(home, 'loaded')))
})

testShells('unrelated service lines and repeated enabled overrides do not block the guard', (t, bash) => {
  const { run } = fixture(t, { role: 'services' }, bash)
  const overrides = '\t\t"com.rdegges.lock-at-login" => enabled\n'
    + '\t\t"label with spaces" => disabled\n\tunrecognized service detail\n'
  const r = run({ DISABLED: withOverride('enabled').replace('\t}\n', overrides + '\t}\n') })
  assert.equal(r.status, 0, r.stderr)
})

testShells('a legacy apply without an Aqua session is not blocked by the guard hook', (t, bash) => {
  const { run, script, home, calls } = fixture(t, {}, bash)
  const r = run({ NOGUI: '1' }, 'set -x\n' + script)
  assert.equal(r.status, 0, r.stderr)
  assert.ok(existsSync(join(home, '.cron/lock-at-login.sh')))
  assert.ok(existsSync(join(home, 'Library/LaunchAgents/com.rdegges.lock-at-login.plist')))
  assert.match(r.stderr, /plutil -lint/)
  assert.match(calls(), /launchctl print gui\/\d+\n/)
  assert.doesNotMatch(calls(), /print-disabled|bootstrap|autoLoginUser|sysadminctl|pmset/)
  const marker = join(home, '.cron/logs/session-policy.FAILED')
  assert.match(readFileSync(marker, 'utf8'), /skipped loading.*no GUI session/)
  assert.equal(run().status, 0)
  assert.equal(existsSync(marker), false)
})

testShells('a changed legacy plist takes effect at the next login', (t, bash) => {
  const { run, home, calls } = fixture(t, { role: 'legacy' }, bash)
  assert.equal(run().status, 0)
  const plist = join(home, 'Library/LaunchAgents/com.rdegges.lock-at-login.plist')
  const installed = readFileSync(plist, 'utf8')
  writeFileSync(plist, installed.replace('<true/>', '<false/>'))
  const marker = join(home, '.cron/logs/session-policy.FAILED')
  writeFileSync(marker, 'earlier failure\n')
  writeFileSync(join(home, 'calls'), '')
  const r = run({ PROBE: 'rdegges', PROBE_RC: '0' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(readFileSync(plist, 'utf8'), installed)
  assert.ok(existsSync(join(home, 'loaded')))
  assert.doesNotMatch(calls(), /bootout|bootstrap|autoLoginUser|sysadminctl|pmset/)
  assert.equal(readFileSync(marker, 'utf8'), 'earlier failure\n')
  assert.equal(run().status, 0)
  assert.equal(existsSync(marker), false)
})

testShells('unrelated diagnostic lines do not hide an immediate lock policy', (t, bash) => {
  const { run } = fixture(t, { role: 'services' }, bash)
  const r = run({ POLICY: '\n' + immediate + '\n\n' })
  assert.equal(r.status, 0, r.stderr)
})

for (const role of ['services', 'agent', 'agnt']) {
  testShells(role + ' fails the apply hook with a marker when no Aqua session exists', (t, bash) => {
    const { run, home } = fixture(t, { role }, bash)
    assert.notEqual(run({ NOGUI: '1' }).status, 0)
    assert.ok(existsSync(join(home, '.cron/logs/session-policy.FAILED')))
    assert.equal(existsSync(join(home, 'loaded')), false)
  })
}
