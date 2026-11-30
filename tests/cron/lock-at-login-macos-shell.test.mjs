// The login guard hook and lock script start with #!/bin/bash. On macOS that
// is bash 3.2.57, and /usr/bin/awk is a BWK awk. lock-at-login.test.mjs runs
// them with the container's bash 5 and mawk, which hides shell differences:
// bash 3.2 does not exit under `set -e` when a bare `[[ ... ]]` statement
// fails (bash 4.1 changed that). Each case here runs under both shells.
// 'macos' needs CRC_MACOS_SH (the bash 3.2 build from tests/run-in-docker.sh)
// and original-awk; without CRC_MACOS_SH it skips, which the Docker report
// rejects as an unexpected skip.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { render } from '../roles/render.mjs'

const MACOS_SH = process.env.CRC_MACOS_SH
const which = name => spawnSync('sh', ['-c', 'command -v "$0"', name], { encoding: 'utf8' }).stdout.trim()
const SHELLS = {
  linux: () => ({ bash: realpathSync(which('bash')), awk: realpathSync(which('awk')) }),
  macos: () => {
    const awk = which('original-awk')
    assert.ok(awk, 'original-awk is not installed (tests/run-in-docker.sh installs it)')
    return { bash: realpathSync(MACOS_SH), awk }
  },
}
const skipFor = shell => shell === 'macos' && !(MACOS_SH && existsSync(MACOS_SH))
  ? 'CRC_MACOS_SH does not name a bash 3.2 build (run tests/run-in-docker.sh)' : false

const missing = 'The domain/default pair of (/Library/Preferences/com.apple.loginwindow, autoLoginUser) does not exist'
const missingKey = "Error: Could not find key 'autoLoginUser' in domain 'com.apple.loginwindow'."
const immediate = '2026-11-29 20:47:00.318 sysadminctl[51040:6484650] screenLock delay is immediate'
const lockOff = '2026-11-29 02:05:07.658 sysadminctl[19436:333509] screenLock is off'
// Shape of macOS 27 `launchctl print-disabled gui/$(id -u)`: a leading blank
// line, tab-indented entries, and (on some Macs) a second block afterwards.
const printDisabled = '\n\tdisabled services = {\n\t\t"com.docker.helper" => enabled\n'
  + '\t\t"com.apple.ScriptMenuApp" => disabled\n\t}\n'
const label = 'com.rdegges.lock-at-login'

function fixture(t, shell, data) {
  const { bash, awk } = SHELLS[shell]()
  const home = mkdtempSync(join(tmpdir(), 'aqua-sh-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  symlinkSync(bash, join(bin, 'bash'))
  symlinkSync(awk, join(bin, 'awk'))
  const stub = (name, body) => writeFileSync(join(bin, name),
    '#!/bin/sh\nprintf "%s\\n" "' + name + ' $*" >> "$HOME/calls"\n' + body + '\n', { mode: 0o755 })
  stub('defaults', [
    'if [ "$1" = -currentHost ]; then',
    '  [ "$2" = write ] && exit 0',
    '  echo "${IDLE_VALUE-300}"; exit 0',
    'fi',
    'printf "%s\\n" "$PROBE"; exit "$PROBE_RC"',
  ].join('\n'))
  stub('sysadminctl', 'printf "%s\\n" "$POLICY"')
  stub('pmset', 'exit 0')
  stub('plutil', 'exec python3 -c \'import plistlib,sys; plistlib.load(open(sys.argv[1],"rb"))\' "$2"')
  stub('launchctl', [
    '[ -z "$NOGUI" ] || { echo "Bad request." >&2; exit 125; }',
    'case $1 in',
    ' print-disabled) printf "%s" "$DISABLED"; exit 0;;',
    ' print) case $2 in gui/*/*) [ -f "$HOME/loaded" ] || exit 113;; esac; exit 0;;',
    ' bootstrap) touch "$HOME/loaded"; "$HOME/.cron/lock-at-login.sh";;',
    ' bootout) rm "$HOME/loaded";;',
    ' *) exit 2;;',
    'esac',
  ].join('\n'))
  // The hook and the lock script it installs both run under the shell under test.
  const hook = render('run_before_00-session-policy.sh.tmpl', data, home)
    .replaceAll(/\/usr\/(s?bin)\/(defaults|sysadminctl|pmset)/g, (_, path, name) => join(bin, name))
    .replaceAll('#!/bin/bash', '#!' + join(bin, 'bash'))
  assert.match(hook, /^#!\//m)
  const run = (extra = {}, input = hook) => spawnSync(join(bin, 'bash'), [], {
    input, encoding: 'utf8',
    env: { PATH: bin + ':' + process.env.PATH, HOME: home, PROBE: missingKey, PROBE_RC: '1', DISABLED: printDisabled, POLICY: immediate, ...extra },
  })
  const calls = () => existsSync(join(home, 'calls')) ? readFileSync(join(home, 'calls'), 'utf8') : ''
  const marker = join(home, '.cron/logs/session-policy.FAILED')
  return { home, run, calls, marker, loaded: () => existsSync(join(home, 'loaded')) }
}

for (const shell of Object.keys(SHELLS)) {
  const it = (name, fn) => test(shell + ' shell: ' + name, { skip: skipFor(shell) }, fn)

  it('the hook really runs under the selected bash', t => {
    const { run } = fixture(t, shell, { role: 'services' })
    const r = run({}, 'printf "%s" "$BASH_VERSION"; if shopt -oq posix; then echo " posix"; fi')
    assert.equal(r.status, 0)
    assert.match(r.stdout, shell === 'macos' ? /^3\.2\.57/ : /^[4-9]\./)
    assert.doesNotMatch(r.stdout, /posix/, '/bin/bash on macOS is not in POSIX mode')
  })

  it('services loads the guard from print-disabled output with a leading blank line and a trailing block', t => {
    const { run, loaded, marker } = fixture(t, shell, { role: 'services' })
    const trailing = '\n\tlogin item associations = {\n\t\t"' + label + '" => disabled\n\t}\n'
    const r = run({ DISABLED: printDisabled + trailing })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(loaded())
    assert.equal(existsSync(marker), false)
  })

  for (const [override, ok] of [['enabled', true], ['false', true], ['disabled', false], ['true', false]]) {
    it('a "' + override + '" override of the guard ' + (ok ? 'permits' : 'blocks') + ' loading', t => {
      const { run, loaded, marker } = fixture(t, shell, { role: 'services' })
      const r = run({ DISABLED: printDisabled.replace('\t}\n', '\t\t"' + label + '" => ' + override + '\n\t}\n') })
      assert.equal(r.status === 0, ok, r.stderr)
      assert.equal(loaded(), ok)
      assert.equal(existsSync(marker), !ok)
    })
  }

  // The hook's comment: "A role change requires a fresh account. A stale guard fails commissioning."
  for (const stale of ['.cron/lock-at-login.sh', 'Library/LaunchAgents/' + label + '.plist']) {
    it('agent fails commissioning when a stale ' + stale.split('/').pop() + ' exists', t => {
      const { run, home, marker } = fixture(t, shell, { role: 'agent' })
      mkdirSync(join(home, stale, '..'), { recursive: true })
      writeFileSync(join(home, stale), '')
      const r = run()
      assert.notEqual(r.status, 0, 'a stale guard must fail the agent apply')
      assert.ok(existsSync(marker))
    })
  }

  it('agent fails commissioning when the guard job is already loaded', t => {
    const { run, home, marker } = fixture(t, shell, { role: 'agent' })
    writeFileSync(join(home, 'loaded'), '')
    assert.notEqual(run().status, 0)
    assert.ok(existsSync(marker))
  })

  // README: services runs `defaults -currentHost write com.apple.screensaver idleTime -int 300`
  // and the hook verifies the value it reads back.
  for (const value of ['0', '600', '']) {
    it('services fails when idleTime reads back as ' + JSON.stringify(value) + ' instead of 300', t => {
      const { run, marker } = fixture(t, shell, { role: 'services' })
      const r = run({ IDLE_VALUE: value })
      assert.notEqual(r.status, 0, 'an unverified idle time must fail the services apply')
      assert.ok(existsSync(marker))
    })
  }

  for (const [policy, ok] of [[immediate, true], ['screenLock delay is immediate', true], [lockOff, false],
    ['2026-11-29 02:05:07.658 sysadminctl[1:2] screenLock delay is 300 seconds', false], [immediate + '\n' + lockOff, false]]) {
    it('services lock policy ' + JSON.stringify(policy.slice(-30)) + (ok ? ' passes' : ' fails'), t => {
      const { run, calls, marker } = fixture(t, shell, { role: 'services' })
      const r = run({ POLICY: policy })
      assert.equal(r.status === 0, ok, r.stderr)
      // The RunAtLoad run sleeps the display once. A failing policy fails that
      // run, so the bootstrap fails the hook before --check.
      assert.equal(calls().match(/pmset displaysleepnow/g)?.length, 1)
      assert.equal(existsSync(marker), !ok)
    })
  }

  const prefix = '2026-11-29 12:34:00.000 defaults[42:315] \n'
  for (const [name, probe, rc, locks] of [['new missing-key message', missingKey, 1, false], ['old missing-pair message', missing, 1, false],
    ['timestamped new message', prefix + missingKey, 1, false], ['timestamped old message', prefix + missing, 1, false],
    ['automatic login on', 'rdegges', 0, true], ['missing key with rc 0', missingKey, 0, true],
    ['missing key followed by another line', missingKey + '\nmore', 1, true],
    ['another domain', missingKey.replace("'com.apple.loginwindow'", "'com.apple.loginwindow.x'"), 1, true],
    ['empty output', '', 1, true]]) {
    for (const data of [{}, { role: 'legacy' }, { homelab: true }, { work: true }]) {
      it('legacy ' + JSON.stringify(data) + ' login probe, ' + name + (locks ? ': locks' : ': skips'), t => {
        const { run, calls, loaded } = fixture(t, shell, data)
        assert.equal(run().status, 0)
        assert.ok(loaded())
        const r = run({ PROBE: probe, PROBE_RC: String(rc) }, 'exec "$HOME/.cron/lock-at-login.sh"')
        assert.equal(r.status, 0, r.stderr)
        assert.equal(calls().includes('pmset displaysleepnow'), locks)
      })
    }
  }

  for (const data of [{}, { work: true }, { homelab: true }]) {
    it('legacy ' + JSON.stringify(data) + ' without a GUI session installs the guard, records the deferral and exits 0', t => {
      const { run, home, calls, marker, loaded } = fixture(t, shell, data)
      const r = run({ NOGUI: '1' })
      assert.equal(r.status, 0, r.stderr)
      assert.ok(existsSync(join(home, '.cron/lock-at-login.sh')))
      assert.ok(existsSync(join(home, 'Library/LaunchAgents', label + '.plist')))
      assert.match(readFileSync(marker, 'utf8'), /no GUI session/)
      assert.doesNotMatch(calls(), /print-disabled|bootstrap|sysadminctl|pmset/)
      assert.equal(loaded(), false)
      // The next apply in a GUI session loads the guard and clears the marker.
      assert.equal(run().status, 0)
      assert.ok(loaded())
      assert.equal(existsSync(marker), false)
    })

    it('legacy ' + JSON.stringify(data) + ' writes a changed plist for a loaded guard without reloading or locking', t => {
      const { run, home, calls, loaded } = fixture(t, shell, data)
      assert.equal(run().status, 0)
      const plist = join(home, 'Library/LaunchAgents', label + '.plist')
      const good = readFileSync(plist, 'utf8')
      writeFileSync(plist, good.replace('<true/>', '<false/>'))
      writeFileSync(join(home, 'calls'), '')
      const r = run({ PROBE: 'rdegges', PROBE_RC: '0' })
      assert.equal(r.status, 0, r.stderr)
      assert.equal(readFileSync(plist, 'utf8'), good)
      assert.ok(loaded())
      assert.doesNotMatch(calls(), /bootout|bootstrap|pmset/)
    })
  }

  for (const role of ['services', 'agent', 'agnt']) {
    it(role + ' without a GUI session fails closed with a marker', t => {
      const { run, marker, loaded } = fixture(t, shell, { role })
      assert.notEqual(run({ NOGUI: '1' }).status, 0)
      assert.ok(existsSync(marker))
      assert.equal(loaded(), false)
    })
  }
}
