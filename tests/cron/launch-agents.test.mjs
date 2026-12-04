// The launchd agents that run the scheduled jobs (private_Library/LaunchAgents,
// .chezmoitemplates/launchagent.plist), the script that loads them
// (run_onchange_after_load-launch-agents.sh.tmpl), and the script that retires
// the old crontab (run_onchange_after_retire-crontab.sh.tmpl).
//
// Run from the repo root (chezmoi, python3, and bash are needed; without
// chezmoi or python3 these tests FAIL, they do not skip; zsh is needed for the
// banner test, which skips without it):
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'apt-get update -qq && apt-get install -y -qq zsh >/dev/null &&
//      sh -c "$(curl -fsLS get.chezmoi.io)" -- -b /usr/local/bin &&
//      node --test tests/cron/'
//
// What a pass proves: every agent renders to a plist that Python's plistlib
// parses, whose Label is its file name, whose command is byte for byte the
// command the old crontab ran for that job, whose schedule is that job's old
// cron schedule, and whose PATH is absolute (also for a HOME with spaces, `&`,
// `<`, and quotes) and passes the Codex installer's ~/.local/bin check, with
// ~/.local/bin ahead of the Homebrew prefixes. The loader's hash header covers the shared template and
// every agent. With a stub launchctl that keeps load state and refuses a
// bootstrap while a label is still loaded, the loader boots out and then
// bootstraps every agent, waits until a booted-out label is really gone, fails
// when that takes over 10s or a bootstrap fails, boots out orphaned
// com.rdegges.* labels and only those, except an orphan whose stub pid is a
// parent of the loader or whose state cannot be read (the run exits 1), and
// never touches the label in XPC_SERVICE_NAME (it loads the others and exits
// 1). A managed job that
// launchd reports as running is neither booted out nor bootstrapped: the run
// passes when its plist equals the saved copy, and exits 1 when the plist
// changed or has no saved copy. A job whose state launchctl print cannot read
// is left alone in the same way, and the run exits 1 (checked against
// stub output; the real text was confirmed by hand on launchd). The
// homelab-only agents render to their own commands: the Tailscale watchdog on a
// 5-minute schedule that skips :15 and :20, and the nightly app update at 02:40,
// 03:40, 04:40, and 05:40, on minutes no other job uses. With `homelab` missing, false,
// and true, .chezmoiignore and the loader agree: a real `chezmoi apply` writes
// exactly the plists the loader's label list names, and the loader bootstraps
// those and only those, also across true -> false -> true. Every scheduled
// agent renders byte for byte as before the template's `service` key; the
// service agent (com.rdegges.claude-remote-control) renders RunAtLoad,
// KeepAlive, ThrottleInterval 60, Interactive, and no schedule; the loader's
// services list is exactly the agents with KeepAlive. The loader leaves a
// loaded or disabled service alone with exit 0, bootstraps one that is not
// loaded, and fails when the state or the disabled list cannot be read. For
// all four combinations of `work` and `homelab`, a real `chezmoi apply` writes
// exactly the plists the loader names and the loader loads those. With a stub
// crontab, the retire script clears crontab.FAILED when `crontab -l` is empty
// or absent, otherwise tries `crontab -r` once (also after a hung `crontab -l`
// is killed at 30s), writes the marker when that fails, and always exits 0. It says
// nothing about the real launchd, macOS bash 3.2, or TCC; those are checked by
// hand on the Mac after merge.

import { testShells } from '../roles/shells.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, chmodSync, rmSync, readdirSync, cpSync, appendFileSync, statSync, symlinkSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SOURCE = new URL('../../', import.meta.url).pathname
const read = (p) => readFileSync(join(SOURCE, p), 'utf8')
const AGENTS_DIR = 'private_Library/LaunchAgents'
const LOADER = 'run_onchange_after_load-launch-agents.sh.tmpl'
const RETIRE = 'run_onchange_after_retire-crontab.sh.tmpl'
const SYS_PATH = '/usr/bin:/bin'
const DARWIN = JSON.stringify({ chezmoi: { os: 'darwin' } })
// macOS runs these scripts with /bin/bash 3.2. TEST_BASH=/path/to/bash-3.2 runs
// the loader and retire tests under that bash instead of the bash on PATH.
const BASH = process.env.TEST_BASH || 'bash'

const hasZsh = spawnSync('sh', ['-c', 'command -v zsh'], { encoding: 'utf8' }).status === 0
const zskip = hasZsh ? false : 'zsh not installed (see the run command at the top)'

// The old crontab's job lines (dot_cron/crontab.tmpl before the move), verbatim.
const OLD_CRONTAB = {
  'vault-snapshot': '5 * * * * { date; $HOME/.cron/vault-snapshot.sh; } > $HOME/.cron/logs/vault-snapshot.log 2>&1',
  'chezmoi': '15 * * * * { date; $HOME/.cron/chezmoi-update.sh; } > $HOME/.cron/logs/chezmoi.log 2>&1',
  'docker-prune': '0 9 * * * { date; if docker info >/dev/null 2>&1; then docker builder prune -af --filter until=72h; docker image prune -af; else echo "docker not running; skipped"; fi; } > $HOME/.cron/logs/docker-prune.log 2>&1',
}
// The daily update job (dot_cron/executable_update.sh) replaced eight of the
// old crontab's jobs: brew, brew-cleanup, asdf, pipx, oh-my-zsh, codex, cf, rea.
const DAILY_AGENTS = {
  'update': {
    schedule: [{ Hour: 10, Minute: 0 }],
    command: '{ date; $HOME/.cron/update.sh; } > $HOME/.cron/logs/update.log 2>&1',
  },
}
const RETIRED = ['asdf', 'brew', 'brew-cleanup', 'cf', 'codex', 'oh-my-zsh', 'pipx', 'rea']
const LABELS = [...Object.keys(OLD_CRONTAB), ...Object.keys(DAILY_AGENTS)].map((j) => `com.rdegges.${j}`).sort()

// Jobs added after the move to launchd, which have no old crontab line. These
// are homelab-only: .chezmoiignore and the loader skip them unless `homelab` is
// true, so LABELS above stays the set every other Mac manages.
const WATCHDOG_MINUTES = [2, 7, 12, 17, 22, 27, 32, 37, 42, 47, 52, 57]
const APP_UPDATE_HOURS = [2, 3, 4, 5]
const HOMELAB_AGENTS = {
  'tailscale-watchdog': {
    schedule: WATCHDOG_MINUTES.map((m) => ({ Minute: m })),
    command: '{ date; $HOME/.cron/tailscale-watchdog.sh; } > $HOME/.cron/logs/tailscale-watchdog.log 2>&1',
  },
  'app-update': {
    schedule: APP_UPDATE_HOURS.map((h) => ({ Hour: h, Minute: 40 })),
    // Appends: the script empties the log itself when it does the pass, so
    // the later "already ran today" runs keep the pass log.
    command: '{ date; $HOME/.cron/app-update.sh; } >> $HOME/.cron/logs/app-update.log 2>&1',
  },
}
const HOMELAB_LABELS = Object.keys(HOMELAB_AGENTS).map((j) => `com.rdegges.${j}`).sort()
// Always-on services (`service` true in the shared template), for personal
// Macs only: .chezmoiignore and the loader skip them when `work` is true.
const SERVICE_AGENTS = {
  'claude-remote-control': {
    command: 'exec "$HOME/.cron/claude-remote-control.sh" >> "$HOME/.cron/logs/claude-remote-control.log" 2>&1',
  },
}
const SERVICE_LABELS = Object.keys(SERVICE_AGENTS).map((j) => `com.rdegges.${j}`).sort()
const LEGACY_HOMELAB_LABELS = [...LABELS, ...HOMELAB_LABELS, ...SERVICE_LABELS].sort()
const HERDR_LABEL = 'com.rdegges.herdr-server'
const ALL_LABELS = [...LEGACY_HOMELAB_LABELS, HERDR_LABEL].sort()
// What a personal Mac that is not the homelab manages: the default render.
const MANAGED = [...LABELS, ...SERVICE_LABELS].sort()
// The labels a Mac manages, by its flags (a missing key is false).
const managedFor = ({ work, homelab } = {}) =>
  [...LABELS, ...(homelab === true ? HOMELAB_LABELS : []), ...(work === true ? [] : SERVICE_LABELS)].sort()
// What each scheduled agent must render to: the old crontab line, or the HOMELAB_AGENTS entry.
const AGENTS = {
  ...Object.fromEntries(Object.entries(OLD_CRONTAB).map(([j, line]) => [j, parseCron(line)])),
  ...DAILY_AGENTS,
  ...HOMELAB_AGENTS,
}

// "m h * * dow cmd" -> { schedule: [StartCalendarInterval dict], command }.
function parseCron(line) {
  const [m, h, dom, mon, dow, ...rest] = line.split(' ')
  assert.equal(dom + mon, '**', `table line uses day-of-month or month: ${line}`)
  const entry = { Minute: Number(m) }
  if (h !== '*') entry.Hour = Number(h)
  if (dow !== '*') entry.Weekday = Number(dow)
  return { schedule: [entry], command: rest.join(' ') }
}

function execTemplate(input, { source = SOURCE, home, data } = {}) {
  const ownHome = !home
  home ??= mkdtempSync(join(tmpdir(), 'launch-agents-'))
  try {
    const args = ['--source', source, '--destination', home]
    if (data) args.push('--override-data', data)
    const r = spawnSync('chezmoi', [...args, 'execute-template'], {
      encoding: 'utf8',
      input,
      env: { PATH: process.env.PATH, HOME: home },
    })
    assert.ifError(r.error)
    assert.equal(r.status, 0, `chezmoi execute-template exited ${r.status}: ${r.stderr}`)
    return r.stdout
  } finally {
    if (ownHome) rmSync(home, { recursive: true, force: true })
  }
}

function parsePlist(xml) {
  const r = spawnSync(
    'python3',
    ['-c', 'import plistlib,sys,json; json.dump(plistlib.loads(sys.stdin.buffer.read()), sys.stdout)'],
    { encoding: 'utf8', input: xml },
  )
  assert.ifError(r.error)
  assert.equal(r.status, 0, `plistlib rejected the plist: ${r.stderr}\n${xml}`)
  return JSON.parse(r.stdout)
}

// A HOME that breaks naive XML: spaces, non-ASCII, &, <, and both quotes.
function hostileHome() {
  const base = mkdtempSync(join(tmpdir(), 'launch-agents-'))
  const home = join(base, `Ränd a&b <c> "d" 'e'`)
  mkdirSync(home)
  return { base, home }
}

// --- Agents ---------------------------------------------------------------------

test('agents: exactly one plist template per job, named com.rdegges.<job>.plist.tmpl', () => {
  const files = readdirSync(join(SOURCE, AGENTS_DIR)).sort()
  assert.deepEqual(files, ALL_LABELS.map((l) => `${l}.plist.tmpl`).sort())
})

for (const job of Object.keys(AGENTS)) {
  const label = `com.rdegges.${job}`
  test(`agent ${label}: valid plist with the expected command, schedule, and log`, () => {
    const { base, home } = hostileHome()
    try {
      const xml = execTemplate(read(`${AGENTS_DIR}/${label}.plist.tmpl`), { home })
      assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n'), 'XML declaration is not at byte 0')
      const p = parsePlist(xml)
      const want = AGENTS[job]

      assert.equal(p.Label, label)
      assert.deepEqual(p.ProgramArguments, ['/bin/sh', '-c', want.command])
      // Byte for byte, again, so a deepEqual quirk cannot hide a difference.
      assert.equal(Buffer.compare(Buffer.from(p.ProgramArguments[2]), Buffer.from(want.command)), 0)
      assert.match(want.command, new RegExp(`> "?\\$HOME/\\.cron/logs/${job}\\.log"? 2>&1$`))
      assert.deepEqual(p.StartCalendarInterval, want.schedule)

      const path = p.EnvironmentVariables.PATH
      assert.equal(path, `${home}/.asdf/shims:${home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`)
      for (const dir of path.split(':')) assert.ok(dir.startsWith('/'), `relative PATH entry ${dir}`)
      assert.deepEqual(p.EnvironmentVariables, {
        PATH: path,
        HOMEBREW_NO_ENV_HINTS: '1',
        HOMEBREW_NO_AUTO_UPDATE: '1',
        HOMEBREW_NO_ASK: '1',
      })
      assert.equal(p.RunAtLoad, false)
      assert.equal(p.ProcessType, 'Background')
      // The command's own redirect keeps today's logs; launchd must not add its own.
      assert.deepEqual(Object.keys(p).sort(), [
        'EnvironmentVariables', 'Label', 'ProcessType', 'ProgramArguments', 'RunAtLoad', 'StartCalendarInterval',
      ])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
}

// Pin the scheduled and service XML from before the login mode.
const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&#34;')
function previousXml(label, { command, schedule }, home) {
  const entries = schedule
    ?.map((e) => '\n\t\t<dict>' + Object.keys(e).sort().map((k) => `\n\t\t\t<key>${k}</key>\n\t\t\t<integer>${e[k]}</integer>`).join('') + '\n\t\t</dict>')
    .join('')
  const h = xmlEscape(home)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Managed by chezmoi (source: private_Library/LaunchAgents/${label}.plist.tmpl). Do not edit in place. -->
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${label}</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/bin/sh</string>
\t\t<string>-c</string>
\t\t<string>${xmlEscape(command)}</string>
\t</array>${schedule ? `
\t<key>StartCalendarInterval</key>
\t<array>${entries}
\t</array>` : ''}
\t<key>EnvironmentVariables</key>
\t<dict>
\t\t<key>PATH</key>
\t\t<string>${h}/.asdf/shims:${h}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
\t\t<key>HOMEBREW_NO_ENV_HINTS</key>
\t\t<string>1</string>
\t\t<key>HOMEBREW_NO_AUTO_UPDATE</key>
\t\t<string>1</string>
\t\t<key>HOMEBREW_NO_ASK</key>
\t\t<string>1</string>
\t</dict>
\t<key>RunAtLoad</key>
\t${schedule ? '<false/>' : `<true/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>ThrottleInterval</key>
\t<integer>60</integer>`}
\t<key>ProcessType</key>
\t<string>${schedule ? 'Background' : 'Interactive'}</string>
</dict>
</plist>
`
}

test('agents: every scheduled agent renders byte for byte as before the `service` key (also for a hostile HOME)', () => {
  const { base, home } = hostileHome()
  try {
    for (const job of Object.keys(AGENTS)) {
      const label = `com.rdegges.${job}`
      const xml = execTemplate(read(`${AGENTS_DIR}/${label}.plist.tmpl`), { home })
      assert.equal(xml, previousXml(label, AGENTS[job], home), label)
      assert.doesNotMatch(xml, /KeepAlive|ThrottleInterval|Interactive/, label)
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

for (const job of Object.keys(SERVICE_AGENTS)) {
  const label = `com.rdegges.${job}`
  test(`service ${label}: valid plist, always on (RunAtLoad, KeepAlive, ThrottleInterval 60, Interactive), no schedule, appended log`, () => {
    const { base, home } = hostileHome()
    try {
      const xml = execTemplate(read(`${AGENTS_DIR}/${label}.plist.tmpl`), { home })
      assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n'), 'XML declaration is not at byte 0')
      const p = parsePlist(xml)
      const want = SERVICE_AGENTS[job]
      assert.equal(xml, previousXml(label, want, home), label)
      assert.equal(p.Label, label)
      assert.deepEqual(p.ProgramArguments, ['/bin/sh', '-c', want.command])
      assert.equal(Buffer.compare(Buffer.from(p.ProgramArguments[2]), Buffer.from(want.command)), 0)
      // exec: the wrapper is launchd's process, so a bootout's TERM reaches it.
      // >>: a long-lived process appends; a truncating > would lose the history.
      assert.match(want.command, new RegExp(`^exec "\\$HOME/\\.cron/${job}\\.sh" >> "\\$HOME/\\.cron/logs/${job}\\.log" 2>&1$`))
      assert.equal(p.RunAtLoad, true)
      assert.equal(p.KeepAlive, true)
      assert.equal(p.ThrottleInterval, 60)
      assert.equal(p.ProcessType, 'Interactive')
      assert.deepEqual(p.EnvironmentVariables, {
        PATH: `${home}/.asdf/shims:${home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOMEBREW_NO_ENV_HINTS: '1',
        HOMEBREW_NO_AUTO_UPDATE: '1',
        HOMEBREW_NO_ASK: '1',
      })
      assert.deepEqual(Object.keys(p).sort(), [
        'EnvironmentVariables', 'KeepAlive', 'Label', 'ProcessType', 'ProgramArguments', 'RunAtLoad', 'ThrottleInterval',
      ])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
}

test('Herdr runs once at Aqua login with TERM and a fresh log', () => {
  const plist = parsePlist(execTemplate(read(`${AGENTS_DIR}/${HERDR_LABEL}.plist.tmpl`)))
  assert.equal(plist.Label, HERDR_LABEL)
  assert.deepEqual(plist.ProgramArguments, ['/bin/sh', '-c',
    'TERM=xterm-256color exec "$HOME/.cron/herdr-server.sh" > "$HOME/.cron/logs/herdr-server.log" 2>&1'])
  assert.equal(plist.RunAtLoad, true)
  assert.equal(plist.ProcessType, 'Interactive')
  assert.equal(plist.LimitLoadToSessionType, 'Aqua')
  assert.deepEqual(Object.keys(plist).sort(), [
    'EnvironmentVariables', 'Label', 'LimitLoadToSessionType', 'ProcessType', 'ProgramArguments', 'RunAtLoad',
  ])
})

test('loader: its services list is exactly the agents whose plist sets KeepAlive', () => {
  const keepAlive = readdirSync(join(SOURCE, AGENTS_DIR))
    .filter((f) => parsePlist(execTemplate(read(`${AGENTS_DIR}/${f}`))).KeepAlive === true)
    .map((f) => f.replace(/\.plist\.tmpl$/, ''))
    .sort()
  assert.deepEqual(keepAlive, SERVICE_LABELS)
  const list = renderLoader().match(/^services=\(\n([\s\S]*?)\n\)$/m)[1]
  assert.deepEqual(list.split('\n').map((l) => l.trim().replace(/^'|'$/g, '')).sort(), SERVICE_LABELS)
})

// `codex update` runs https://chatgpt.com/codex/install.sh. Its add_to_path()
// appends a `# >>> Codex installer >>>` block to ~/.zprofile unless
// `case ":$PATH:" in *":$BIN_DIR:"*)` matches, with BIN_DIR="$HOME/.local/bin";
// chezmoi then deletes that block on the next update. It also edits the profile
// when `command -v codex` finds a copy under /opt/homebrew or /usr/local (a
// "brew" conflict), so ~/.local/bin must come before those. This is the
// installer's check copied as of 2026-10-17, not the installer itself.
const INSTALLER_PATH_CHECK = 'case ":$PATH:" in *":$HOME/.local/bin:"*) exit 0 ;; esac; exit 1'

function agentPath(home, source = SOURCE) {
  const tmpl = readFileSync(join(source, AGENTS_DIR, 'com.rdegges.chezmoi.plist.tmpl'), 'utf8')
  return parsePlist(execTemplate(tmpl, { source, home })).EnvironmentVariables.PATH
}

test('agents: the job PATH passes the Codex installer check, so `codex update` leaves ~/.zprofile alone', () => {
  for (const make of [() => { const b = mkdtempSync(join(tmpdir(), 'launch-agents-')); return { base: b, home: b } }, hostileHome]) {
    const { base, home } = make()
    try {
      const path = agentPath(home)
      const r = spawnSync('/bin/sh', ['-c', INSTALLER_PATH_CHECK], { encoding: 'utf8', env: { PATH: path, HOME: home } })
      assert.equal(r.status, 0, `installer would edit ~/.zprofile: HOME=${home} PATH=${path}`)

      const dirs = path.split(':')
      const local = dirs.indexOf(`${home}/.local/bin`)
      assert.ok(local >= 0, path)
      assert.ok(local < dirs.indexOf('/opt/homebrew/bin') && local < dirs.indexOf('/usr/local/bin'), `~/.local/bin is after a Homebrew prefix: ${path}`)

      // The codex in ~/.local/bin is the one `command -v codex` finds, so the
      // installer sees no conflicting install.
      mkdirSync(join(home, '.local/bin'), { recursive: true })
      writeFileSync(join(home, '.local/bin/codex'), '#!/bin/sh\n')
      chmodSync(join(home, '.local/bin/codex'), 0o755)
      const found = spawnSync('/bin/sh', ['-c', 'command -v codex'], { encoding: 'utf8', env: { PATH: path, HOME: home } })
      assert.equal(found.stdout.trim(), `${home}/.local/bin/codex`)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  }
})

test('agents: the installer check fails on the old PATH without ~/.local/bin (the check is not vacuous)', () => {
  const src = mkdtempSync(join(tmpdir(), 'launch-agents-src-'))
  const home = mkdtempSync(join(tmpdir(), 'launch-agents-'))
  try {
    for (const p of ['.chezmoitemplates', AGENTS_DIR]) cpSync(join(SOURCE, p), join(src, p), { recursive: true })
    const tmpl = join(src, '.chezmoitemplates/launchagent.plist')
    const text = readFileSync(tmpl, 'utf8')
    const old = text.replace('{{ .home | html }}/.local/bin:', '')
    assert.notEqual(old, text, 'the shared template no longer has the ~/.local/bin entry this test removes')
    writeFileSync(tmpl, old)
    const path = agentPath(home, src)
    assert.equal(path, `${home}/.asdf/shims:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`)
    const r = spawnSync('/bin/sh', ['-c', INSTALLER_PATH_CHECK], { encoding: 'utf8', env: { PATH: path, HOME: home } })
    assert.equal(r.status, 1)
  } finally {
    rmSync(src, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('agents: the command is XML-escaped in the source XML, not passed through raw', () => {
  const xml = execTemplate(read(`${AGENTS_DIR}/com.rdegges.docker-prune.plist.tmpl`))
  const cmd = xml.match(/<string>(\{ date;.*)<\/string>/)[1]
  assert.doesNotMatch(cmd, /[<>"']|&(?!(amp|lt|gt|#34|#39);)/, cmd)
  assert.match(cmd, /&gt;\/dev\/null 2&gt;&amp;1/)
})

test('agents: the Tailscale watchdog runs every 5 minutes and never at :15 or :20 (the hourly chezmoi apply)', () => {
  const p = parsePlist(execTemplate(read(`${AGENTS_DIR}/com.rdegges.tailscale-watchdog.plist.tmpl`)))
  const minutes = p.StartCalendarInterval.map((e) => {
    assert.deepEqual(Object.keys(e), ['Minute'], 'an entry limits more than the minute')
    return e.Minute
  })
  assert.equal(minutes.length, 12)
  for (let i = 1; i < minutes.length; i++) assert.equal(minutes[i] - minutes[i - 1], 5, minutes.join(','))
  assert.ok(minutes[0] < 5 && minutes[11] + 5 - 60 === minutes[0], `gap across the hour: ${minutes.join(',')}`)
  assert.ok(!minutes.includes(15) && !minutes.includes(20), minutes.join(','))
})

test('agents: the app update runs at 02:40-05:40, inside its own 02:00-05:59 window, on a minute no other job uses', () => {
  const p = parsePlist(execTemplate(read(`${AGENTS_DIR}/com.rdegges.app-update.plist.tmpl`)))
  assert.deepEqual(p.StartCalendarInterval.map((e) => [e.Hour, e.Minute]), [[2, 40], [3, 40], [4, 40], [5, 40]])
  // The script's hour guard passes only 02-05; each run must fall inside it.
  assert.match(read('dot_cron/executable_app-update.sh'), /^ {8}02 \| 03 \| 04 \| 05\) ;;$/m)
  assert.match(p.ProgramArguments[2], / >> \$HOME\/\.cron\/logs\/app-update\.log 2>&1$/, 'the app update must append to its log')
  assert.match(read('dot_cron/executable_app-update.sh'), /^: > "\$logs\/app-update\.log"$/m)
  const others = Object.entries(AGENTS).filter(([j]) => j !== 'app-update').flatMap(([, a]) => a.schedule.map((e) => e.Minute))
  assert.ok(!others.includes(40), `another job runs at :40: ${others.join(',')}`)
})

test('agents: each job file keeps its job comment and only calls the shared template', () => {
  for (const label of ALL_LABELS) {
    const src = read(`${AGENTS_DIR}/${label}.plist.tmpl`)
    assert.match(src, /^\{\{- \/\* \S[\s\S]*? \*\/ -\}\}\n\{\{ template "launchagent\.plist" \(dict\n/, label)
    assert.match(src, new RegExp(`"label" "${label.replace(/\./g, '\\.')}"\n`), label)
  }
})

test('chezmoiignore: Library/LaunchAgents is ignored off darwin and managed on darwin', () => {
  const ignored = (os) =>
    execTemplate(read('.chezmoiignore'), { data: JSON.stringify({ work: false, chezmoi: { os } }) })
      .split('\n')
      .includes('Library/LaunchAgents')
  assert.equal(ignored('linux'), true)
  assert.equal(ignored('darwin'), false)
})

// The three ways a Mac can hold the flag: no key (has not re-run `chezmoi init`
// since the flag was added), false, and true.
const HOMELAB_CASES = [['missing', {}], ['false', { homelab: false }], ['true', { homelab: true }]]
const isHomelab = (extra) => extra.homelab === true
const HOMELAB_PATHS = [
  'Library/LaunchAgents/com.rdegges.tailscale-watchdog.plist',
  '.cron/tailscale-watchdog.sh',
  'Library/LaunchAgents/com.rdegges.app-update.plist',
  '.cron/app-update.sh',
]

test('chezmoi.toml.tmpl: homelab is asked once with promptBoolOnce, default false, next to work', () => {
  const t = read('.chezmoi.toml.tmpl')
  assert.match(t, /^\{\{- \$homelab := promptBoolOnce \. "homelab" "[^"]+" false -\}\}$/m)
  assert.match(t, /^\[data\]\n  work = \{\{ \$work \}\}\n  homelab = \{\{ \$homelab \}\}$/m)
})

for (const [name, extra] of HOMELAB_CASES) {
  test(`chezmoiignore: homelab ${name}: the homelab-only plist and script are ${isHomelab(extra) ? 'managed' : 'ignored'}`, () => {
    const lines = execTemplate(read('.chezmoiignore'), { data: JSON.stringify({ work: false, chezmoi: { os: 'darwin' }, ...extra }) }).split('\n')
    for (const path of HOMELAB_PATHS) assert.equal(lines.includes(path), !isHomelab(extra), path)
  })

  test(`full source: homelab ${name}: chezmoi ${isHomelab(extra) ? 'manages' : 'does not manage'} the homelab plists and scripts`, () => {
    const home = mkdtempSync(join(tmpdir(), 'launch-agents-'))
    try {
      const data = JSON.stringify({ work: false, chezmoi: { os: 'darwin' }, ...extra })
      const r = spawnSync('chezmoi', ['--source', SOURCE, '--destination', home, '--override-data', data, 'managed', '--include=files'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: home },
      })
      assert.ifError(r.error)
      assert.equal(r.status, 0, `chezmoi managed exited ${r.status}: ${r.stderr}`)
      const managed = r.stdout.split('\n')
      // A control: the other agents are managed either way.
      assert.ok(managed.includes('Library/LaunchAgents/com.rdegges.chezmoi.plist'), r.stdout)
      for (const path of HOMELAB_PATHS) assert.equal(managed.includes(path), isHomelab(extra), path)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
}

test('retired jobs: no template is left, and .chezmoiremove deletes each deployed plist', () => {
  const files = readdirSync(join(SOURCE, AGENTS_DIR))
  const remove = read('.chezmoiremove').split('\n')
  for (const job of RETIRED) {
    assert.ok(!files.includes(`com.rdegges.${job}.plist.tmpl`), job)
    assert.ok(remove.includes(`Library/LaunchAgents/com.rdegges.${job}.plist`), `${job} is not in .chezmoiremove`)
  }
})

test('chezmoiremove: the old ~/.cron/crontab goes, and its source and installer are gone', () => {
  assert.ok(read('.chezmoiremove').split('\n').includes('.cron/crontab'))
  assert.equal(existsSync(join(SOURCE, 'dot_cron/crontab.tmpl')), false)
  assert.equal(existsSync(join(SOURCE, 'run_onchange_install-crontab.sh.tmpl')), false)
})

// --- Loader: render ---------------------------------------------------------------

const renderLoader = (opts = {}) => execTemplate(readFileSync(join(opts.source ?? SOURCE, LOADER), 'utf8'), { data: DARWIN, ...opts })

test('loader: renders only on darwin; the darwin render parses under bash -n', () => {
  assert.equal(execTemplate(read(LOADER), { data: JSON.stringify({ chezmoi: { os: 'linux' } }) }), '')
  const s = renderLoader()
  assert.match(s, /^#!\/bin\/bash\n/)
  const r = spawnSync(BASH, ['-n'], { encoding: 'utf8', input: s })
  assert.equal(r.status, 0, r.stderr)
})

test('loader: the hash header names the shared template and every agent; the label list is every agent', () => {
  const s = renderLoader()
  const hashes = [...s.matchAll(/^# (\S+) hash: ([0-9a-f]{64})$/gm)].map((m) => m[1])
  assert.deepEqual(hashes, ['launchagent.plist', ...MANAGED.map((l) => `${l}.plist.tmpl`).sort()])
  const list = s.match(/^labels=\(\n([\s\S]*?)\n\)$/m)[1]
  assert.deepEqual(list.split('\n').map((l) => l.trim()).sort(), MANAGED.map((l) => `'${l}'`))
})

const loaderLabels = (script) => script.match(/^labels=\(\n([\s\S]*?)\n\)$/m)[1].split('\n').map((l) => l.trim().replace(/^'|'$/g, '')).sort()

for (const [name, extra] of HOMELAB_CASES) {
  test(`loader: homelab ${name}: renders, and its labels and hash header are ${isHomelab(extra) ? 'every agent' : 'every agent but the homelab-only ones'}`, () => {
    const s = renderLoader({ data: JSON.stringify({ chezmoi: { os: 'darwin' }, ...extra }) })
    const want = isHomelab(extra) ? LEGACY_HOMELAB_LABELS : MANAGED
    assert.deepEqual(loaderLabels(s), want)
    const hashes = [...s.matchAll(/^# (\S+) hash: ([0-9a-f]{64})$/gm)].map((m) => m[1])
    assert.deepEqual(hashes, ['launchagent.plist', ...want.map((l) => `${l}.plist.tmpl`).sort()])
  })
}

test('loader: changing only the shared template, or only one agent, changes the rendered script', () => {
  const base = mkdtempSync(join(tmpdir(), 'launch-agents-src-'))
  try {
    for (const p of ['.chezmoitemplates', AGENTS_DIR, LOADER]) cpSync(join(SOURCE, p), join(base, p), { recursive: true })
    const before = renderLoader({ source: base })
    assert.equal(before, renderLoader({ source: base }), 'render is not stable')

    appendFileSync(join(base, '.chezmoitemplates/launchagent.plist'), '<!-- changed -->\n')
    const afterTemplate = renderLoader({ source: base })
    assert.notEqual(afterTemplate, before)
    const changed = (a, b) => a.split('\n').filter((l, i) => l !== b.split('\n')[i])
    assert.deepEqual(changed(afterTemplate, before).map((l) => l.split(' ')[1]), ['launchagent.plist'])

    appendFileSync(join(base, AGENTS_DIR, 'com.rdegges.update.plist.tmpl'), '\n')
    const afterAgent = renderLoader({ source: base })
    assert.deepEqual(changed(afterAgent, afterTemplate).map((l) => l.split(' ')[1]), ['com.rdegges.update.plist.tmpl'])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

// --- Loader: behavior with a stub launchctl ----------------------------------------

// Load state lives in $STATE/loaded/<label>. A bootstrap of a label that is still
// loaded fails like the real one, so a loader that does not wait out a slow
// bootout fails. STUB_SLOW labels stay visible to `print` for 3 calls after
// bootout; STUB_STICKY labels never go away; STUB_BOOTSTRAP_FAIL labels refuse
// to load; STUB_BOOTSTRAP_HANG labels hang on bootstrap; STUB_DISABLED labels
// are listed under "disabled services" (as the real `launchctl print` does,
// loaded or not); STUB_PRINT_DOMAIN_FAIL makes `launchctl print gui/<uid>` fail.
// `print gui/<uid>/<label>` of a loaded label says `state = not running`, or
// `state = running` for STUB_RUNNING labels (a job that is running right now);
// with STUB_PID="<label>=<pid> ..." it also prints that label's `pid = <pid>` line;
// for STUB_PRINT_FAIL labels it fails with an error other than "not found"
// (launchd busy or a bad request), so the job's state is unknown.
// `print-disabled gui/<uid>` lists STUB_DISABLED labels as `=> disabled` and
// STUB_ENABLED labels as `=> enabled`, in the real format; it fails when
// STUB_PRINT_DISABLED_FAIL is set.
const LAUNCHCTL =
  '#!/bin/sh\n' +
  'echo "$*" >> "$CALLS"\n' +
  'dom="gui/$(id -u)"\n' +
  'has() { case " $2 " in *" $1 "*) return 0 ;; esac; return 1; }\n' +
  'case "$1" in\n' +
  'print)\n' +
  '  if [ "$2" = "$dom" ]; then\n' +
  '    [ -n "${STUB_PRINT_DOMAIN_FAIL:-}" ] && { echo "Bad request." >&2; exit 1; }\n' +
  '    echo "$dom = {"; echo "\tservices = {"\n' +
  '    for f in "$STATE"/loaded/*; do [ -e "$f" ] && printf "\\t\\t%s\\t-\\t%s\\n" 0 "${f##*/}"; done\n' +
  '    echo "\t}"\n' +
  '    if [ -n "${STUB_DISABLED:-}" ]; then echo "\tdisabled services = {"; for d in $STUB_DISABLED; do printf "\\t\\t\\"%s\\" => disabled\\n" "$d"; done; echo "\t}"; fi\n' +
  '    echo "}"; exit 0\n' +
  '  fi\n' +
  '  l=${2#"$dom"/}; [ "$l" != "$2" ] || exit 64\n' +
  '  [ -e "$STATE/loaded/$l" ] || { echo "Could not find service" >&2; exit 113; }\n' +
  '  has "$l" "${STUB_PRINT_FAIL:-}" && { echo "Bad request." >&2; exit 1; }\n' +
  '  if has "$l" "${STUB_RUNNING:-}"; then printf "\\tstate = running\\n"; else printf "\\tstate = not running\\n"; fi\n' +
  '  case " ${STUB_PID:-} " in *" $l="*) p=" ${STUB_PID} "; p=${p#*" $l="}; printf "\\tpid = %s\\n" "${p%% *}" ;; esac\n' +
  '  if [ -e "$STATE/linger/$l" ]; then\n' +
  '    n=$(cat "$STATE/linger/$l")\n' +
  '    if [ "$n" -gt 0 ]; then echo $((n - 1)) > "$STATE/linger/$l"; exit 0; fi\n' +
  '    rm -f "$STATE/linger/$l" "$STATE/loaded/$l"; echo "Could not find service" >&2; exit 113\n' +
  '  fi\n' +
  '  exit 0 ;;\n' +
  'print-disabled)\n' +
  '  [ "$2" = "$dom" ] || exit 64\n' +
  '  [ -n "${STUB_PRINT_DISABLED_FAIL:-}" ] && { echo "Bad request." >&2; exit 1; }\n' +
  '  printf "\\tdisabled services = {\\n"\n' +
  '  for d in ${STUB_ENABLED:-}; do printf "\\t\\t\\"%s\\" => enabled\\n" "$d"; done\n' +
  '  for d in ${STUB_DISABLED:-}; do printf "\\t\\t\\"%s\\" => disabled\\n" "$d"; done\n' +
  '  printf "\\t}\\n"; exit 0 ;;\n' +
  'bootout)\n' +
  '  l=${2#"$dom"/}; [ "$l" != "$2" ] || exit 64\n' +
  '  [ -e "$STATE/loaded/$l" ] || { echo "Boot-out failed: 3: No such process" >&2; exit 3; }\n' +
  '  has "$l" "${STUB_STICKY:-}" && exit 0\n' +
  '  if has "$l" "${STUB_SLOW:-}"; then echo 3 > "$STATE/linger/$l"; else rm -f "$STATE/loaded/$l"; fi\n' +
  '  exit 0 ;;\n' +
  'bootstrap)\n' +
  '  [ "$2" = "$dom" ] || exit 64\n' +
  '  l=$(basename "$3" .plist)\n' +
  '  [ -f "$3" ] || { echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; }\n' +
  '  has "$l" "${STUB_BOOTSTRAP_FAIL:-}" && { echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; }\n' +
  '  has "$l" "${STUB_BOOTSTRAP_HANG:-}" && exec sleep 600\n' +
  '  [ -e "$STATE/loaded/$l" ] && { echo "Bootstrap failed: 5: Input/output error (still loaded)" >&2; exit 5; }\n' +
  '  touch "$STATE/loaded/$l"; exit 0 ;;\n' +
  'esac\n' +
  'exit 64\n'

const LOADER_SCRIPT = renderLoader()

function loaderSandbox({ loaded = [], plists = MANAGED } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'launch-agents-run-'))
  const home = join(base, 'home dir')
  const bin = join(base, 'bin')
  const state = join(base, 'state')
  const agents = join(home, 'Library', 'LaunchAgents')
  for (const d of [bin, join(state, 'loaded'), join(state, 'linger'), agents]) mkdirSync(d, { recursive: true })
  writeFileSync(join(bin, 'launchctl'), LAUNCHCTL)
  chmodSync(join(bin, 'launchctl'), 0o755)
  for (const l of plists) writeFileSync(join(agents, `${l}.plist`), '<plist/>\n')
  for (const l of loaded) writeFileSync(join(state, 'loaded', l), '')
  const script = join(base, 'load-launch-agents.sh')
  writeFileSync(script, LOADER_SCRIPT)
  const calls = join(base, 'calls')
  writeFileSync(calls, '')
  const uid = String(process.getuid())
  return {
    home,
    agents,
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    loaded: () => readdirSync(join(state, 'loaded')).sort(),
    dom: `gui/${uid}`,
    run(env = {}, bash = BASH) {
      const t0 = Date.now()
      const r = spawnSync(bash, [script], {
        encoding: 'utf8',
        env: { HOME: home, PATH: `${bin}:${SYS_PATH}`, CALLS: calls, STATE: state, ...env },
      })
      r.elapsed = (Date.now() - t0) / 1000
      return r
    },
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  }
}

function withLoader(opts, fn) {
  const sb = loaderSandbox(opts)
  try {
    return fn(sb)
  } finally {
    sb.cleanup()
  }
}

// The calls that name one label, in order.
const callsFor = (sb, label) =>
  sb.calls().filter((c) => c.endsWith(`/${label}`) || c.endsWith(`/${label}.plist`)).map((c) => c.split(' ')[0])

testShells('loader: fresh machine: bootstraps every agent from ~/Library/LaunchAgents, exits 0, makes ~/.cron/logs', (t, bash) =>
  withLoader({}, (sb) => {
    const r = sb.run({}, bash)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), MANAGED)
    for (const l of MANAGED) {
      assert.ok(sb.calls().includes(`bootstrap ${sb.dom} ${join(sb.agents, `${l}.plist`)}`), l)
      assert.match(r.stdout, new RegExp(`^launch-agents: loaded ${l.replace(/\./g, '\\.')}$`, 'm'))
    }
    assert.ok(existsSync(join(sb.home, '.cron', 'logs')))
  }))

test('loader: already loaded: each scheduled label is booted out, confirmed gone, then bootstrapped; a service is left alone', () =>
  withLoader({ loaded: MANAGED }, (sb) => {
    const r = sb.run()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), MANAGED)
    for (const l of LABELS) assert.deepEqual(callsFor(sb, l), ['print', 'bootout', 'print', 'bootstrap'], l)
    for (const l of SERVICE_LABELS) assert.deepEqual(callsFor(sb, l), ['print'], l)
  }))

test('loader: a slow bootout is waited out before the bootstrap', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ STUB_SLOW: 'com.rdegges.update com.rdegges.chezmoi' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), MANAGED)
    for (const l of ['com.rdegges.update', 'com.rdegges.chezmoi'])
      assert.deepEqual(callsFor(sb, l), ['print', 'bootout', 'print', 'print', 'print', 'print', 'bootstrap'], l)
  }))

test('loader: a label still loaded 10s after bootout is not bootstrapped and fails the run', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ STUB_STICKY: 'com.rdegges.docker-prune' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.ok(r.elapsed >= 9 && r.elapsed < 25, `waited ${r.elapsed}s`)
    assert.match(r.stderr, /com\.rdegges\.docker-prune still loaded 10s after bootout/)
    const sticky = callsFor(sb, 'com.rdegges.docker-prune')
    assert.equal(sticky.includes("bootstrap"), false, sticky.join(" "))
    // Every other label still gets reloaded.
    for (const l of LABELS.filter((l) => l !== 'com.rdegges.docker-prune')) assert.ok(callsFor(sb, l).includes('bootstrap'), l)
  }))

test('loader: one failed bootstrap still loads the rest and exits non-zero', () =>
  withLoader({}, (sb) => {
    const r = sb.run({ STUB_BOOTSTRAP_FAIL: 'com.rdegges.vault-snapshot' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stderr, /ERROR: launchctl bootstrap gui\/\d+ com\.rdegges\.vault-snapshot failed/)
    assert.deepEqual(sb.loaded(), MANAGED.filter((l) => l !== 'com.rdegges.vault-snapshot'))
  }))

test('loader: a managed plist missing from ~/Library/LaunchAgents fails the run', () =>
  withLoader({ plists: MANAGED.filter((l) => l !== 'com.rdegges.update') }, (sb) => {
    const r = sb.run()
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), MANAGED.filter((l) => l !== 'com.rdegges.update'))
  }))

test('loader: boots out orphaned com.rdegges.* labels only, even when their plist file is still there', () =>
  withLoader({ loaded: ['com.rdegges.old-job', 'com.apple.keep', 'org.other.rdegges'], plists: [...MANAGED, 'com.rdegges.old-job'] }, (sb) => {
    const r = sb.run()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, 'com.rdegges.old-job'), ['print', 'bootout', 'print'])
    assert.deepEqual(sb.loaded(), [...MANAGED, 'com.apple.keep', 'org.other.rdegges'].sort())
    assert.ok(!sb.calls().some((c) => c.includes('com.apple.keep') || c.includes('org.other.rdegges')), sb.calls().join('\n'))
  }))

test('loader: an orphan that will not go away fails the run', () =>
  withLoader({ loaded: ['com.rdegges.old-job'] }, (sb) => {
    const r = sb.run({ STUB_STICKY: 'com.rdegges.old-job' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), [...MANAGED, 'com.rdegges.old-job'].sort())
  }))

test('loader: when the domain cannot be listed, orphans are not checked and the run fails', () =>
  withLoader({}, (sb) => {
    const r = sb.run({ STUB_PRINT_DOMAIN_FAIL: '1' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stderr, /orphaned agents not checked/)
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: inside com.rdegges.chezmoi it never touches that label, loads the others, and exits 1', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ XPC_SERVICE_NAME: 'com.rdegges.chezmoi' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, 'com.rdegges.chezmoi'), [])
    const others = LABELS.filter((l) => l !== 'com.rdegges.chezmoi')
    assert.equal(others.length, LABELS.length - 1)
    for (const l of others) assert.deepEqual(callsFor(sb, l), ['print', 'bootout', 'print', 'bootstrap'], l)
    assert.deepEqual(sb.loaded(), MANAGED, 'the running job was unloaded')
    assert.equal(
      r.stderr,
      "launch-agents: com.rdegges.chezmoi not reloaded from inside itself; run 'chezmoi apply' interactively\n",
    )
  }))

test('loader: a managed job that is running now is not booted out; the others load and the run fails', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ STUB_RUNNING: 'com.rdegges.update' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, 'com.rdegges.update'), ['print'], 'only asked for its state')
    const others = LABELS.filter((l) => l !== 'com.rdegges.update')
    assert.equal(others.length, LABELS.length - 1)
    for (const l of others) assert.deepEqual(callsFor(sb, l), ['print', 'bootout', 'print', 'bootstrap'], l)
    assert.deepEqual(sb.loaded(), MANAGED, 'the running job was unloaded')
    assert.match(r.stderr, /^launch-agents: com\.rdegges\.update is running; not reloaded/m)
  }))

test('loader: a job skipped while running is reloaded by the next apply once it has finished', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    let r = sb.run({ STUB_RUNNING: 'com.rdegges.docker-prune' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.doesNotMatch(r.stdout, /loaded com\.rdegges\.docker-prune$/m)
    const before = sb.calls().length
    r = sb.run()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.stderr, '')
    assert.match(r.stdout, /^launch-agents: loaded com\.rdegges\.docker-prune$/m)
    const second = sb.calls().slice(before).filter((c) => c.endsWith('/com.rdegges.docker-prune') || c.endsWith('/com.rdegges.docker-prune.plist'))
    assert.deepEqual(second.map((c) => c.split(' ')[0]), ['print', 'bootout', 'print', 'bootstrap'])
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: several running jobs are each skipped and reported; orphans are still cleaned up', () =>
  withLoader({ loaded: [...LABELS, 'com.rdegges.old-job'] }, (sb) => {
    const running = ['com.rdegges.update', 'com.rdegges.docker-prune', 'com.rdegges.vault-snapshot']
    const r = sb.run({ STUB_RUNNING: running.join(' ') })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    for (const l of running) {
      assert.deepEqual(callsFor(sb, l), ['print'], l)
      assert.match(r.stderr, new RegExp(`^launch-agents: ${l.replace(/\./g, '\\.')} is running; not reloaded`, 'm'))
    }
    for (const l of LABELS.filter((x) => !running.includes(x))) assert.deepEqual(callsFor(sb, l), ['print', 'bootout', 'print', 'bootstrap'], l)
    assert.deepEqual(callsFor(sb, 'com.rdegges.old-job'), ['print', 'bootout', 'print'])
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: inside com.rdegges.chezmoi, which is running, the self rule wins: no launchctl call names it', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ XPC_SERVICE_NAME: 'com.rdegges.chezmoi', STUB_RUNNING: 'com.rdegges.chezmoi com.rdegges.update' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, 'com.rdegges.chezmoi'), [])
    assert.deepEqual(callsFor(sb, 'com.rdegges.update'), ['print'])
    assert.doesNotMatch(r.stderr, /com\.rdegges\.chezmoi is running/)
    assert.match(r.stderr, /com\.rdegges\.chezmoi not reloaded from inside itself/)
    assert.match(r.stderr, /com\.rdegges\.update is running; not reloaded/)
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: a "state = not running" job is not mistaken for a running one', () =>
  withLoader({ loaded: ['com.rdegges.update'] }, (sb) => {
    const r = sb.run()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, 'com.rdegges.update'), ['print', 'bootout', 'print', 'bootstrap'])
    assert.doesNotMatch(r.stderr, /is running/)
  }))

test('loader: a loaded job whose state cannot be read is not booted out, and the run fails', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ STUB_PRINT_FAIL: 'com.rdegges.update' })
    assert.ok(!callsFor(sb, 'com.rdegges.update').includes('bootout'), callsFor(sb, 'com.rdegges.update').join(' '))
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stderr, /com\.rdegges\.update failed \(exit 1\); not reloaded/)
  }))

// An orphan whose process is a parent of this apply (for example a Remote
// Control server that a `work` flip retired, running the apply in one of its
// sessions) is never booted out: that would stop the apply. The node test
// runner is a real parent of the loader, so its pid stands in for the job's.
test('loader: an orphan that runs this apply is not booted out, and the run fails', () =>
  withLoader({ loaded: ['com.rdegges.old-job'] }, (sb) => {
    const r = sb.run({ STUB_PID: `com.rdegges.old-job=${process.pid}` })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, 'com.rdegges.old-job'), ['print'])
    assert.match(r.stderr, /^launch-agents: com\.rdegges\.old-job runs this apply; not booted out \(run 'chezmoi apply' in a terminal\)$/m)
    assert.ok(sb.loaded().includes('com.rdegges.old-job'))
  }))

test('loader: an orphan whose state cannot be read is not booted out, and the run fails', () =>
  withLoader({ loaded: ['com.rdegges.old-job'] }, (sb) => {
    const r = sb.run({ STUB_PRINT_FAIL: 'com.rdegges.old-job' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, 'com.rdegges.old-job'), ['print'])
    assert.match(r.stderr, /cannot tell whether this apply runs inside com\.rdegges\.old-job; not booted out/)
  }))

test('loader: an orphan running under another process is booted out; XPC_SERVICE_NAME does not save it', () =>
  withLoader({ loaded: ['com.rdegges.old-job'] }, (sb) => {
    const other = spawn('sleep', ['30'])
    try {
      const r = sb.run({ XPC_SERVICE_NAME: 'com.rdegges.old-job', STUB_PID: `com.rdegges.old-job=${other.pid}` })
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.deepEqual(callsFor(sb, 'com.rdegges.old-job'), ['print', 'bootout', 'print'])
      assert.equal(sb.loaded().includes('com.rdegges.old-job'), false)
    } finally {
      other.kill()
    }
  }))

// When ps fails during the walk, the loader cannot tell, so that orphan stays.
// An orphan with no process (no pid line) needs no walk and is still booted out.
test('loader: ps fails while checking a running orphan: it is not booted out, the other orphan is, and the run fails', () =>
  withLoader({ loaded: ['com.rdegges.old-job', 'com.rdegges.idle-job'] }, (sb) => {
    const other = spawn('sleep', ['30'])
    try {
      writeFileSync(join(sb.home, '..', 'bin', 'ps'), '#!/bin/sh\necho "ps: failed" >&2\nexit 1\n', { mode: 0o755 })
      const r = sb.run({ STUB_PID: `com.rdegges.old-job=${other.pid}` })
      assert.equal(r.status, 1, r.stdout + r.stderr)
      assert.deepEqual(callsFor(sb, 'com.rdegges.old-job'), ['print'])
      assert.deepEqual(callsFor(sb, 'com.rdegges.idle-job'), ['print', 'bootout', 'print'])
      assert.match(r.stderr, /cannot tell whether this apply runs inside com\.rdegges\.old-job; not booted out/)
      assert.ok(sb.loaded().includes('com.rdegges.old-job'))
      assert.equal(sb.loaded().includes('com.rdegges.idle-job'), false)
    } finally {
      other.kill()
    }
  }))

// Orphans (retired com.rdegges.* jobs) get no running check: one that is mid-run
// when its plist is retired is killed by the bootout.
test.todo('PROPOSED CONTRACT: loader: a running orphan is not booted out until it finishes', () =>
  withLoader({ loaded: ['com.rdegges.old-job'] }, (sb) => {
    sb.run({ STUB_RUNNING: 'com.rdegges.old-job' })
    assert.ok(!callsFor(sb, 'com.rdegges.old-job').includes('bootout'), callsFor(sb, 'com.rdegges.old-job').join(' '))
  }))

test('loader: an XPC_SERVICE_NAME that is not a managed label (a terminal) changes nothing', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ XPC_SERVICE_NAME: 'application.com.apple.Terminal.1234' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    for (const l of LABELS) assert.deepEqual(callsFor(sb, l), ['print', 'bootout', 'print', 'bootstrap'], l)
  }))

test('loader: A->B->A: interactive apply, then the hourly job (its plist is the loaded one, so exit 0), then interactive again', () =>
  withLoader({}, (sb) => {
    let r = sb.run()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const before = sb.calls().length
    r = sb.run({ XPC_SERVICE_NAME: 'com.rdegges.chezmoi' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.stderr, '')
    assert.match(r.stdout, /^launch-agents: com\.rdegges\.chezmoi runs this apply and its plist did not change; left alone$/m)
    assert.deepEqual(sb.calls().slice(before).filter((c) => c.includes('com.rdegges.chezmoi')), [], 'the hourly job touched its own label')
    assert.deepEqual(sb.loaded(), MANAGED)
    r = sb.run()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.stderr, '')
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: inside com.rdegges.chezmoi, a changed chezmoi plist fails the run until an interactive apply loads it', () =>
  withLoader({}, (sb) => {
    assert.equal(sb.run().status, 0)
    const self = { XPC_SERVICE_NAME: 'com.rdegges.chezmoi' }
    // Another agent changes: the hourly job reloads it and does not fail.
    writeFileSync(join(sb.agents, 'com.rdegges.update.plist'), '<plist>changed</plist>\n')
    let r = sb.run(self)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    // Its own plist changes: it cannot reload itself, so the run fails, each time.
    writeFileSync(join(sb.agents, 'com.rdegges.chezmoi.plist'), '<plist>changed</plist>\n')
    for (let i = 0; i < 2; i++) {
      r = sb.run(self)
      assert.equal(r.status, 1, r.stdout + r.stderr)
      assert.match(r.stderr, /com\.rdegges\.chezmoi not reloaded from inside itself; run 'chezmoi apply' interactively/)
    }
    // The interactive apply loads it; the next hourly run passes again.
    assert.equal(sb.run().status, 0)
    r = sb.run(self)
    assert.equal(r.status, 0, r.stdout + r.stderr)
  }))

// Inside the hourly job, a program started from the job's shell can see
// XPC_SERVICE_NAME=0. The loader then finds a running job, not itself.
test('loader: a running job with an unchanged plist is left alone and the run passes, whatever XPC_SERVICE_NAME says', () =>
  withLoader({}, (sb) => {
    assert.equal(sb.run().status, 0)
    for (const label of ['com.rdegges.chezmoi', 'com.rdegges.update'])
      for (const xpc of [undefined, '0', 'application.com.apple.Terminal.1234']) {
        const before = callsFor(sb, label).length
        const env = { STUB_RUNNING: label }
        if (xpc !== undefined) env.XPC_SERVICE_NAME = xpc
        const r = sb.run(env)
        assert.equal(r.status, 0, `${label} ${xpc}: ${r.stdout}${r.stderr}`)
        assert.equal(r.stderr, '')
        assert.deepEqual(callsFor(sb, label).slice(before), ['print'])
        assert.ok(r.stdout.split('\n').includes(`launch-agents: ${label} is running and its plist did not change; left alone`), r.stdout)
      }
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: a running job whose saved copy is gone is not booted out, and the run fails', () =>
  withLoader({}, (sb) => {
    assert.equal(sb.run().status, 0)
    rmSync(join(sb.home, '.cron/loaded/com.rdegges.chezmoi.plist'))
    const before = callsFor(sb, 'com.rdegges.chezmoi').length
    const r = sb.run({ STUB_RUNNING: 'com.rdegges.chezmoi' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.equal(r.stderr, "launch-agents: com.rdegges.chezmoi is running; not reloaded (run 'chezmoi apply' when it is idle)\n")
    assert.deepEqual(callsFor(sb, 'com.rdegges.chezmoi').slice(before), ['print'])
  }))

// A changed plist of one running job must not be hidden by another running job
// that passes, in either order of the label list.
test('loader: with an unchanged and a changed job both running, neither is touched, the idle jobs reload, and the run fails for the changed one only', () =>
  withLoader({}, (sb) => {
    const pair = ['com.rdegges.chezmoi', 'com.rdegges.update']
    for (const [changed, same] of [pair, [...pair].reverse()]) {
      assert.equal(sb.run().status, 0)
      writeFileSync(join(sb.agents, `${changed}.plist`), `<plist>changed ${changed}</plist>\n`)
      const before = sb.calls().length
      const r = sb.run({ XPC_SERVICE_NAME: '0', STUB_RUNNING: pair.join(' ') })
      assert.equal(r.status, 1, r.stdout + r.stderr)
      assert.ok(r.stderr.includes(changed) && !r.stderr.includes(same), r.stderr)
      assert.ok(r.stdout.includes(`${same} is running and its plist did not change`), r.stdout)
      const calls = sb.calls().slice(before).filter((c) => /^(bootout|bootstrap) /.test(c))
      assert.ok(!calls.some((c) => pair.some((l) => c.endsWith(`/${l}`) || c.endsWith(`/${l}.plist`))), calls.join('\n'))
      assert.equal(calls.filter((c) => c.startsWith('bootstrap ')).length, LABELS.length - 2)
      assert.deepEqual(sb.loaded(), MANAGED)
    }
  }))

test('loader: a running job is never excused by an empty copy, a prefix copy, or a plist that is gone', () =>
  withLoader({}, (sb) => {
    const label = 'com.rdegges.update'
    const copy = join(sb.home, '.cron/loaded', `${label}.plist`)
    const plist = join(sb.agents, `${label}.plist`)
    for (const spoil of [() => writeFileSync(copy, ''), () => writeFileSync(copy, '<plist'), () => rmSync(plist),
      () => { rmSync(plist); rmSync(copy) }]) {
      writeFileSync(plist, '<plist/>\n')
      assert.equal(sb.run().status, 0)
      spoil()
      const before = callsFor(sb, label).length
      const r = sb.run({ STUB_RUNNING: label })
      assert.equal(r.status, 1, spoil + r.stdout + r.stderr)
      assert.deepEqual(callsFor(sb, label).slice(before), ['print'])
    }
  }))

test('loader: A->B->A of a running job: pass, fail while its plist differs from the loaded one, pass again', () =>
  withLoader({}, (sb) => {
    const label = 'com.rdegges.update'
    const plist = join(sb.agents, `${label}.plist`)
    const a = readFileSync(plist, 'utf8')
    assert.equal(sb.run().status, 0)
    for (const [text, want] of [[a, 0], ['<plist>b</plist>\n', 1], ['<plist>b</plist>\n', 1], [a, 0]]) {
      writeFileSync(plist, text)
      assert.equal(sb.run({ STUB_RUNNING: label }).status, want, text)
    }
    assert.deepEqual(callsFor(sb, label).filter((c) => c === 'bootstrap').length, 1)
  }))

test('loader: a saved copy that matches does not excuse a job whose state cannot be read', () =>
  withLoader({}, (sb) => {
    assert.equal(sb.run().status, 0)
    const before = callsFor(sb, 'com.rdegges.chezmoi').length
    const r = sb.run({ STUB_PRINT_FAIL: 'com.rdegges.chezmoi' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stderr, /com\.rdegges\.chezmoi failed \(exit 1\); not reloaded/)
    assert.deepEqual(callsFor(sb, 'com.rdegges.chezmoi').slice(before), ['print'])
  }))

// The seam the loader tests above leave open: the real chezmoi-update.sh
// calls a chezmoi that runs the real loader, as the hourly job does. The
// default XPC_SERVICE_NAME is 0, as a program below the job can see it.
const runUpdater = (sb, env = {}) => {
  const base = join(sb.home, '..')
  const cm = join(base, 'chezmoi')
  writeFileSync(cm, `#!/bin/sh\nexec ${BASH} "${join(base, 'load-launch-agents.sh')}"\n`)
  chmodSync(cm, 0o755)
  return spawnSync('sh', [join(SOURCE, 'dot_cron/executable_chezmoi-update.sh')], {
    encoding: 'utf8',
    env: { HOME: sb.home, PATH: `${join(base, 'bin')}:${SYS_PATH}`, CALLS: join(base, 'calls'), STATE: join(base, 'state'),
      CHEZMOI: cm, WAIT_FOR_NETWORK: '/bin/true', XPC_SERVICE_NAME: '0', ...env },
  })
}
const FAILED_MARKER = (sb) => join(sb.home, '.cron/logs/chezmoi.FAILED')

test('seam: the hourly job (XPC_SERVICE_NAME=0, its own label running, plist unchanged) ends ok and clears the marker', () =>
  withLoader({}, (sb) => {
    assert.equal(sb.run().status, 0)
    writeFileSync(FAILED_MARKER(sb), 'old failure\n')
    const r = runUpdater(sb, { STUB_RUNNING: 'com.rdegges.chezmoi' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /^chezmoi-update: ok$/m)
    assert.equal(existsSync(FAILED_MARKER(sb)), false)
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('seam: the hourly job with a changed own plist fails and writes the marker', () =>
  withLoader({}, (sb) => {
    assert.equal(sb.run().status, 0)
    writeFileSync(join(sb.agents, 'com.rdegges.chezmoi.plist'), '<plist>changed</plist>\n')
    const r = runUpdater(sb, { STUB_RUNNING: 'com.rdegges.chezmoi' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.ok(existsSync(FAILED_MARKER(sb)))
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

// chezmoi-update.sh is also run by hand. Then the job is not its parent, and it
// may not be loaded at all. An unloaded hourly job must not be reported as ok:
// either load it or fail.
test('seam: chezmoi-update.sh run by hand while the chezmoi job is not loaded does not report ok and leave it unloaded', () =>
  withLoader({}, (sb) => {
    assert.equal(sb.run().status, 0)
    rmSync(join(sb.home, '..', 'state', 'loaded', 'com.rdegges.chezmoi'))
    const r = runUpdater(sb, { XPC_SERVICE_NAME: 'application.com.apple.Terminal.1234' })
    assert.ok(r.status !== 0 || sb.loaded().includes('com.rdegges.chezmoi'),
      'exit 0, but the hourly job is not loaded and nothing will load it: ' + r.stdout + r.stderr)
  }))

test('seam: chezmoi-update.sh run by hand while the chezmoi job is idle reloads a changed chezmoi plist', () =>
  withLoader({}, (sb) => {
    assert.equal(sb.run().status, 0)
    writeFileSync(join(sb.agents, 'com.rdegges.chezmoi.plist'), '<plist>changed</plist>\n')
    const before = callsFor(sb, 'com.rdegges.chezmoi').length
    const r = runUpdater(sb, { XPC_SERVICE_NAME: 'application.com.apple.Terminal.1234' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, 'com.rdegges.chezmoi').slice(before), ['print', 'bootout', 'print', 'bootstrap'])
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: the copy of a loaded plist is written only after a bootstrap that worked', () =>
  withLoader({}, (sb) => {
    const r = sb.run({ STUB_BOOTSTRAP_FAIL: 'com.rdegges.chezmoi' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.ok(!existsSync(join(sb.home, '.cron', 'loaded', 'com.rdegges.chezmoi.plist')))
    assert.ok(existsSync(join(sb.home, '.cron', 'loaded', 'com.rdegges.update.plist')))
    // No copy, so a run from inside the job still fails closed.
    assert.equal(sb.run({ XPC_SERVICE_NAME: 'com.rdegges.chezmoi' }).status, 1)
  }))

// A PATH dir with only the tools the scripts and stubs need, and no
// timeout/gtimeout: a Mac without Homebrew coreutils.
function noTimeoutPath(base) {
  const tools = join(base, 'tools')
  mkdirSync(tools)
  for (const t of ['bash', 'sh', 'mkdir', 'id', 'grep', 'sort', 'sleep', 'cat', 'rm', 'touch', 'basename', 'mktemp']) {
    const r = spawnSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' })
    assert.equal(r.status, 0, `${t} not found`)
    symlinkSync(r.stdout.trim(), join(tools, t))
  }
  return tools
}

test('loader: without timeout/gtimeout on PATH it still loads every agent unbounded and exits 0', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const tools = noTimeoutPath(join(sb.home, '..'))
    const PATH = `${join(sb.home, '..', 'bin')}:${tools}`
    assert.notEqual(spawnSync('sh', ['-c', 'command -v timeout || command -v gtimeout'], { env: { PATH } }).status, 0, 'timeout leaked onto PATH')
    const r = sb.run({ PATH, STUB_SLOW: 'com.rdegges.update' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), MANAGED)
    assert.deepEqual(callsFor(sb, 'com.rdegges.update'), ['print', 'bootout', 'print', 'print', 'print', 'print', 'bootstrap'])
  }))

test('loader: a hung bootstrap is killed at 30s; the other agents still load and the run fails', () =>
  withLoader({}, (sb) => {
    const r = sb.run({ STUB_BOOTSTRAP_HANG: 'com.rdegges.docker-prune' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.ok(r.elapsed >= 29 && r.elapsed < 45, `took ${r.elapsed}s`)
    assert.match(r.stderr, /ERROR: launchctl bootstrap gui\/\d+ com\.rdegges\.docker-prune failed/)
    assert.deepEqual(sb.loaded(), MANAGED.filter((l) => l !== 'com.rdegges.docker-prune'))
  }))

test('loader: a com.rdegges.* label listed only under "disabled services" does not fail the run', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ STUB_DISABLED: 'com.rdegges.gone com.rdegges.update' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), MANAGED)
    // A disabled managed label is still a managed label: never treated as an orphan.
    assert.doesNotMatch(r.stdout, /booting out com\.rdegges\.update /)
  }))

// --- Loader: services (always on; never reloaded here) ------------------------------

const SERVICE = 'com.rdegges.claude-remote-control'
const printDisabledCalls = (sb) => sb.calls().filter((c) => c.startsWith('print-disabled '))

for (const running of [false, true]) {
  test(`loader: a loaded service (${running ? 'running' : 'not running'}) is left alone and the run does not fail`, () =>
    withLoader({ loaded: MANAGED }, (sb) => {
      const r = sb.run(running ? { STUB_RUNNING: SERVICE } : {})
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.equal(r.stderr, '')
      assert.deepEqual(callsFor(sb, SERVICE), ['print'])
      assert.match(r.stdout, /^launch-agents: com\.rdegges\.claude-remote-control is loaded; left alone/m)
      assert.deepEqual(sb.loaded(), MANAGED)
    }))
}

test('loader: a service that is not loaded is bootstrapped (after a disabled check that names a look-alike label)', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ STUB_ENABLED: SERVICE, STUB_DISABLED: `${SERVICE}-old com.rdegges.claude-remote` })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, SERVICE), ['print', 'bootstrap'])
    assert.equal(printDisabledCalls(sb).length, 1)
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: a disabled service that is not loaded is skipped, and the run does not fail', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ STUB_DISABLED: SERVICE })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.stderr, '')
    assert.deepEqual(callsFor(sb, SERVICE), ['print'])
    assert.match(r.stdout, /^launch-agents: com\.rdegges\.claude-remote-control is disabled; not loaded$/m)
    assert.deepEqual(sb.loaded(), LABELS)
    // A disabled managed service is not an orphan either.
    assert.doesNotMatch(r.stdout, /booting out com\.rdegges\.claude-remote-control/)
  }))

test('loader: a disabled service that is still loaded is left alone', () =>
  withLoader({ loaded: MANAGED }, (sb) => {
    const r = sb.run({ STUB_DISABLED: SERVICE })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, SERVICE), ['print'])
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: when the disabled list cannot be read, a service that is not loaded is not bootstrapped and the run fails', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ STUB_PRINT_DISABLED_FAIL: '1' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, SERVICE), ['print'])
    assert.match(r.stderr, /ERROR: launchctl print-disabled gui\/\d+ failed; com\.rdegges\.claude-remote-control not loaded/)
    assert.deepEqual(sb.loaded(), LABELS)
    // The scheduled jobs still reload.
    for (const l of LABELS) assert.deepEqual(callsFor(sb, l), ['print', 'bootout', 'print', 'bootstrap'], l)
  }))

test('loader: a service whose state cannot be read is neither booted out nor bootstrapped, and the run fails', () =>
  withLoader({ loaded: MANAGED }, (sb) => {
    const r = sb.run({ STUB_PRINT_FAIL: SERVICE })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, SERVICE), ['print'])
    assert.match(r.stderr, /launchctl print gui\/\d+\/com\.rdegges\.claude-remote-control failed \(exit 1\); not loaded/)
  }))

test('loader: a failed service bootstrap fails the run', () =>
  withLoader({ loaded: LABELS }, (sb) => {
    const r = sb.run({ STUB_BOOTSTRAP_FAIL: SERVICE })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stderr, /ERROR: launchctl bootstrap gui\/\d+ com\.rdegges\.claude-remote-control failed/)
  }))

// XPC_SERVICE_NAME no longer decides anything here: a loaded service is left
// alone, also when this apply runs in a session that it started.
test('loader: run from a session the service started, the loaded service is only printed and the run does not fail', () =>
  withLoader({ loaded: MANAGED }, (sb) => {
    const r = sb.run({ XPC_SERVICE_NAME: SERVICE, STUB_RUNNING: SERVICE, STUB_PID: `${SERVICE}=${process.pid}` })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, SERVICE), ['print'])
    for (const l of LABELS) assert.deepEqual(callsFor(sb, l), ['print', 'bootout', 'print', 'bootstrap'], l)
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

test('loader: A->B->A: service loaded and left alone, then gone (booted out by hand) and bootstrapped, then left alone again', () =>
  withLoader({ loaded: MANAGED }, (sb) => {
    let r = sb.run({ STUB_RUNNING: SERVICE })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(callsFor(sb, SERVICE), ['print'])
    rmSync(join(sb.home, '..', 'state', 'loaded', SERVICE))
    const n = sb.calls().length
    r = sb.run()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.calls().slice(n).filter((c) => c.includes(SERVICE)).map((c) => c.split(' ')[0]), ['print', 'bootstrap'])
    const m = sb.calls().length
    r = sb.run({ STUB_RUNNING: SERVICE })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.calls().slice(m).filter((c) => c.includes(SERVICE)).map((c) => c.split(' ')[0]), ['print'])
    assert.deepEqual(sb.loaded(), MANAGED)
  }))

// --- Retire crontab ---------------------------------------------------------------

test('retire: darwin-only after_ script that runs after the loader', () => {
  assert.equal(execTemplate(read(RETIRE), { data: JSON.stringify({ chezmoi: { os: 'linux' } }) }), '')
  assert.match(execTemplate(read(RETIRE), { data: DARWIN }), /^#!\/bin\/bash\n/)
  assert.equal(execTemplate(read(RETIRE), { data: JSON.stringify({ role: 'services', chezmoi: { os: 'darwin' } }) }), '')
  assert.match(read(RETIRE), /Delete this script once every machine shows an empty `crontab -l`\./)
  // chezmoi runs after_ scripts in target-name order (the real order is proven
  // by the `chezmoi apply` test below).
  const target = (f) => f.replace(/^run_onchange_after_/, '').replace(/\.tmpl$/, '')
  assert.ok(LOADER.startsWith('run_onchange_after_') && RETIRE.startsWith('run_onchange_after_'))
  assert.ok(target(LOADER) < target(RETIRE), `${target(LOADER)} sorts after ${target(RETIRE)}`)
})

const RETIRE_SCRIPT = execTemplate(read(RETIRE), { data: DARWIN })
const MARKER_TEXT = "run 'crontab -r && rm -f ~/.cron/logs/crontab.FAILED' once to finish the launchd migration\n"

// STUB_L: what `crontab -l` does; STUB_R: what `crontab -r` does.
const CRONTAB =
  '#!/bin/sh\n' +
  'echo "crontab $*" >> "$CALLS"\n' +
  'case "$1:${STUB_L:-empty}:${STUB_R:-ok}" in\n' +
  '-l:empty:*) exit 0 ;;\n' +
  '-l:comments:*) printf "# DO NOT EDIT THIS FILE\\n\\n   # another\\n\\t\\n"; exit 0 ;;\n' +
  '-l:jobs:*) printf "SHELL=/bin/sh\\n15 * * * * { date; true; }\\n"; exit 0 ;;\n' +
  '-l:none:*) echo "crontab: no crontab for $(id -un)" >&2; exit 1 ;;\n' +
  '-l:error:*) echo "crontab: tmp/tmp.42: Operation not permitted" >&2; exit 1 ;;\n' +
  '-l:hang:*) exec sleep 600 ;;\n' +
  '-r:*:ok) exit 0 ;;\n' +
  '-r:*:fail) echo "crontab: tmp/tmp.43: Operation not permitted" >&2; exit 1 ;;\n' +
  'esac\n' +
  'exit 64\n'

function retireSandbox() {
  const base = mkdtempSync(join(tmpdir(), 'retire-crontab-'))
  const home = join(base, 'Ränd all')
  const bin = join(base, 'bin')
  mkdirSync(home)
  mkdirSync(bin)
  writeFileSync(join(bin, 'crontab'), CRONTAB)
  chmodSync(join(bin, 'crontab'), 0o755)
  const script = join(base, 'retire-crontab.sh')
  writeFileSync(script, RETIRE_SCRIPT)
  const calls = join(base, 'calls')
  writeFileSync(calls, '')
  const logs = join(home, '.cron', 'logs')
  const marker = join(logs, 'crontab.FAILED')
  return {
    home,
    logs,
    marker,
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    resetCalls: () => writeFileSync(calls, ''),
    seedMarker() {
      mkdirSync(logs, { recursive: true })
      writeFileSync(marker, 'old\n')
      writeFileSync(join(logs, 'cf.FAILED'), 'cf is broken\n')
    },
    run(env = {}, bash = BASH) {
      const t0 = Date.now()
      const r = spawnSync(bash, [script], {
        encoding: 'utf8',
        env: { HOME: home, PATH: `${bin}:${SYS_PATH}`, CALLS: calls, ...env },
      })
      r.elapsed = (Date.now() - t0) / 1000
      return r
    },
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  }
}

function withRetire(fn) {
  const sb = retireSandbox()
  try {
    return fn(sb)
  } finally {
    sb.cleanup()
  }
}

function assertCleared(sb, r) {
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(existsSync(sb.marker), false, 'crontab.FAILED left behind')
  // Only its own marker.
  if (existsSync(join(sb.logs, 'cf.FAILED'))) assert.equal(readFileSync(join(sb.logs, 'cf.FAILED'), 'utf8'), 'cf is broken\n')
}

function assertMarked(sb, r) {
  assert.equal(r.status, 0, 'a failed removal must not fail the apply: ' + r.stdout + r.stderr)
  assert.equal(readFileSync(sb.marker, 'utf8'), MARKER_TEXT)
}

for (const kind of ['empty', 'comments', 'none']) {
  testShells(`retire: \`crontab -l\` ${kind}: no removal, marker cleared, exit 0`, (t, bash) =>
    withRetire((sb) => {
      sb.seedMarker()
      const r = sb.run({ STUB_L: kind }, bash)
      assertCleared(sb, r)
      assert.deepEqual(sb.calls(), ['crontab -l'])
    }))
}

for (const kind of ['jobs', 'error']) {
  test(`retire: \`crontab -l\` ${kind}: one \`crontab -r\`; success clears the marker`, () =>
    withRetire((sb) => {
      sb.seedMarker()
      const r = sb.run({ STUB_L: kind, STUB_R: 'ok' })
      assertCleared(sb, r)
      assert.deepEqual(sb.calls(), ['crontab -l', 'crontab -r'])
    }))

  test(`retire: \`crontab -l\` ${kind}: one \`crontab -r\`; failure writes the marker and exits 0`, () =>
    withRetire((sb) => {
      const r = sb.run({ STUB_L: kind, STUB_R: 'fail' })
      assertMarked(sb, r)
      assert.deepEqual(sb.calls(), ['crontab -l', 'crontab -r'])
    }))
}

test('retire: a hung `crontab -l` is killed at 30s, then `crontab -r` is tried once', () =>
  withRetire((sb) => {
    const r = sb.run({ STUB_L: 'hang', STUB_R: 'fail' })
    assert.ok(r.elapsed >= 29 && r.elapsed < 45, `took ${r.elapsed}s`)
    assertMarked(sb, r)
    assert.deepEqual(sb.calls(), ['crontab -l', 'crontab -r'])
  }))

test('retire: A->B->A: failure marks, a later empty crontab clears, a new failure marks once (replaced)', () =>
  withRetire((sb) => {
    assertMarked(sb, sb.run({ STUB_L: 'jobs', STUB_R: 'fail' }))
    assertCleared(sb, sb.run({ STUB_L: 'none' }))
    assertMarked(sb, sb.run({ STUB_L: 'jobs', STUB_R: 'fail' }))
    assertMarked(sb, sb.run({ STUB_L: 'error', STUB_R: 'fail' }))
  }))

test('retire: the marker shows in the zshrc banner, and the command it names clears it', { skip: zskip }, () =>
  withRetire((sb) => {
    sb.run({ STUB_L: 'jobs', STUB_R: 'fail' })
    const line = read('dot_zshrc')
      .split('\n')
      .find((l) => l.includes('.FAILED') && !l.trimStart().startsWith('#'))
    const banner = () => spawnSync('zsh', ['-f', '-c', line], { encoding: 'utf8', env: { HOME: sb.home, PATH: SYS_PATH } }).stdout
    assert.equal(banner(), `\x1b[31mcron: ${MARKER_TEXT.trimEnd()}\x1b[0m\n`)
    // The marker's own fix, with the stub crontab standing in for the real one.
    const fix = MARKER_TEXT.match(/^run '(.*)' once/)[1]
    const r = spawnSync('sh', ['-c', fix], { encoding: 'utf8', env: { HOME: sb.home, PATH: `${join(sb.home, '..', 'bin')}:${SYS_PATH}`, CALLS: '/dev/null', STUB_R: 'ok' } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(banner(), '')
  }))

test('retire: without timeout/gtimeout on PATH a failed removal still writes the marker and exits 0', () =>
  withRetire((sb) => {
    const tools = noTimeoutPath(join(sb.home, '..'))
    const r = sb.run({ PATH: `${join(sb.home, '..', 'bin')}:${tools}`, STUB_L: 'jobs', STUB_R: 'fail' })
    assertMarked(sb, r)
    assert.deepEqual(sb.calls(), ['crontab -l', 'crontab -r'])
  }))

// --- Real chezmoi apply (agents, loader, retire; stub launchctl and crontab) -------

// A scratch source with only the launchd pieces, applied with .chezmoi.os forced
// to darwin so the loader and retire scripts really run, from chezmoi, against
// the stubs. Never touches the real HOME or the real launchd.
function applySandbox(extra = {}) {
  const base = mkdtempSync(join(tmpdir(), 'launch-agents-apply-'))
  const src = join(base, 'src')
  const home = join(base, 'home dir')
  const bin = join(base, 'bin')
  const state = join(base, 'state')
  for (const d of [src, home, bin, join(state, 'loaded'), join(state, 'linger')]) mkdirSync(d, { recursive: true })
  // .chezmoiignore too, so the homelab gate applies; it reads .work, so the data sets it.
  for (const p of ['.chezmoitemplates', AGENTS_DIR, LOADER, RETIRE, '.chezmoiignore']) cpSync(join(SOURCE, p), join(src, p), { recursive: true })
  writeFileSync(join(bin, 'launchctl'), LAUNCHCTL)
  writeFileSync(join(bin, 'crontab'), CRONTAB)
  chmodSync(join(bin, 'launchctl'), 0o755)
  chmodSync(join(bin, 'crontab'), 0o755)
  const cfg = join(base, 'chezmoi.toml')
  writeFileSync(cfg, '')
  const calls = join(base, 'calls')
  writeFileSync(calls, '')
  const cz = (extra) => ['--source', src, '--destination', home, '--config', cfg, '--no-tty', '--override-data', JSON.stringify({ work: false, chezmoi: { os: 'darwin' }, ...extra })]
  return {
    src,
    home,
    agents: join(home, 'Library', 'LaunchAgents'),
    loaded: () => readdirSync(join(state, 'loaded')).sort(),
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    resetCalls: () => writeFileSync(calls, ''),
    apply: (env = {}, data = extra) =>
      spawnSync('chezmoi', [...cz(data), 'apply', '--force'], {
        encoding: 'utf8',
        env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, CALLS: calls, STATE: state, STUB_L: 'jobs', STUB_R: 'ok', ...env },
      }),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  }
}

test('apply: every agent lands at the path the loader bootstraps, not group/world-writable, under a private ~/Library', () => {
  const sb = applySandbox()
  try {
    const r = sb.apply()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    // The loader hard-codes $HOME/Library/LaunchAgents/<label>.plist for every
    // label in its list; chezmoi must write exactly those files.
    const labels = LOADER_SCRIPT.match(/^labels=\(\n([\s\S]*?)\n\)$/m)[1].split('\n').map((l) => l.trim().replace(/^'|'$/g, ''))
    assert.deepEqual(readdirSync(sb.agents).sort(), labels.map((l) => `${l}.plist`).sort())
    for (const l of labels) {
      const f = join(sb.agents, `${l}.plist`)
      const st = statSync(f)
      assert.ok(st.isFile(), f)
      // launchd refuses an agent plist that group or others can write.
      assert.equal(st.mode & 0o022, 0, `${l}.plist mode ${(st.mode & 0o777).toString(8)}`)
      assert.equal(parsePlist(readFileSync(f, 'utf8')).Label, l)
    }
    assert.equal(statSync(join(sb.home, 'Library')).mode & 0o077, 0, '~/Library is not private')
    assert.deepEqual(sb.loaded(), MANAGED)
  } finally {
    sb.cleanup()
  }
})

test('apply: loader then retire, in that order; a self-run failure is retried by the next apply; then neither reruns until an agent changes', () => {
  const sb = applySandbox()
  try {
    const idx = (calls, re) => calls.map((c, i) => (re.test(c) ? i : -1)).filter((i) => i >= 0)
    // Within one apply, no crontab call comes before a launchctl call.
    const assertRetireAfterLoader = (calls) => {
      const lastLaunchctl = Math.max(-1, ...idx(calls, /^(bootstrap|bootout|print) /))
      for (const i of idx(calls, /^crontab /)) assert.ok(i > lastLaunchctl, `crontab ran before the loader finished:\n${calls.join('\n')}`)
    }

    // 1. The hourly job (inside com.rdegges.chezmoi): the other scheduled
    // jobs and the service load, apply fails.
    let r = sb.apply({ XPC_SERVICE_NAME: 'com.rdegges.chezmoi' })
    assert.notEqual(r.status, 0, 'a self-run must fail the apply so the banner shows: ' + r.stdout + r.stderr)
    assert.equal(idx(sb.calls(), /^bootstrap /).length, LABELS.length, sb.calls().join('\n'))
    assert.deepEqual(sb.loaded(), MANAGED.filter((l) => l !== 'com.rdegges.chezmoi'))

    assertRetireAfterLoader(sb.calls())
    const retiredInStep1 = idx(sb.calls(), /^crontab -l$/).length

    // 2. Interactive apply: the failed loader is not recorded as done, so it
    // runs again: the scheduled jobs reload, the loaded service does not.
    sb.resetCalls()
    r = sb.apply()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    let calls = sb.calls()
    assert.equal(idx(calls, /^bootstrap /).length, LABELS.length, calls.join('\n'))
    assert.ok(!calls.some((c) => /^(bootout|bootstrap) .*claude-remote-control/.test(c)), calls.join('\n'))
    assert.deepEqual(sb.loaded(), MANAGED)
    // Retire ran in step 1 or here, exactly once overall, and only after the loader.
    assertRetireAfterLoader(calls)
    assert.equal(retiredInStep1 + idx(calls, /^crontab -l$/).length, 1, 'retire must run exactly once')

    // 3. Nothing changed: neither script runs.
    sb.resetCalls()
    r = sb.apply()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.calls(), [])

    // 4. One agent changes: the loader reloads every scheduled job; retire stays done.
    appendFileSync(join(sb.src, AGENTS_DIR, 'com.rdegges.update.plist.tmpl'), '\n')
    r = sb.apply()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    calls = sb.calls()
    assert.equal(idx(calls, /^bootstrap /).length, LABELS.length, calls.join('\n'))
    assert.deepEqual(idx(calls, /^crontab /), [])
  } finally {
    sb.cleanup()
  }
})

for (const [name, extra] of HOMELAB_CASES) {
  test(`apply: homelab ${name}: chezmoi writes exactly the plists the loader names, and the loader loads exactly those`, () => {
    const sb = applySandbox(extra)
    try {
      const r = sb.apply()
      assert.equal(r.status, 0, r.stdout + r.stderr)
      const labels = loaderLabels(renderLoader({ data: JSON.stringify({ chezmoi: { os: 'darwin' }, ...extra }) }))
      assert.deepEqual(labels, isHomelab(extra) ? LEGACY_HOMELAB_LABELS : MANAGED)
      assert.deepEqual(readdirSync(sb.agents).sort(), labels.map((l) => `${l}.plist`).sort())
      assert.deepEqual(sb.loaded(), labels)
    } finally {
      sb.cleanup()
    }
  })
}

// The hourly job as chezmoi really runs it: chezmoi records the loader as done
// only when it passed, so the running rule decides whether the next apply retries.
test('apply: the hourly job (its own label running, XPC_SERVICE_NAME=0) passes for another agent, and for its own plist fails every hour until it is idle', () => {
  const sb = applySandbox()
  try {
    const hourly = { XPC_SERVICE_NAME: '0', STUB_RUNNING: 'com.rdegges.chezmoi' }
    const own = () => sb.calls().filter((c) => /^(bootout|bootstrap) .*com\.rdegges\.chezmoi(\.plist)?$/.test(c))
    const change = (job) => {
      const f = join(sb.src, AGENTS_DIR, `com.rdegges.${job}.plist.tmpl`)
      const t = readFileSync(f, 'utf8')
      writeFileSync(f, t.replace('{ date;', '{ date; true;'))
      assert.notEqual(readFileSync(f, 'utf8'), t)
    }
    assert.equal(sb.apply().status, 0)

    sb.resetCalls()
    change('update')
    let r = sb.apply(hourly)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(sb.calls().some((c) => /^bootstrap .*com\.rdegges\.update\.plist$/.test(c)), sb.calls().join('\n'))
    assert.deepEqual(own(), [])

    // The pass was recorded: the next hourly run does not run the loader.
    sb.resetCalls()
    assert.equal(sb.apply(hourly).status, 0)
    assert.deepEqual(sb.calls(), [])

    change('chezmoi')
    for (let i = 0; i < 2; i++) {
      sb.resetCalls()
      r = sb.apply(hourly)
      assert.notEqual(r.status, 0, `hour ${i}: ${r.stdout}${r.stderr}`)
      assert.deepEqual(own(), [])
    }
    sb.resetCalls()
    r = sb.apply()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(own().length, 2, sb.calls().join('\n'))
    sb.resetCalls()
    assert.equal(sb.apply(hourly).status, 0)
    assert.deepEqual(sb.calls(), [])
  } finally {
    sb.cleanup()
  }
})

test('apply: only the agent role loads the Herdr login job', t => {
  for (const role of ['legacy', 'services', 'agent']) {
    const sb = applySandbox({ role })
    t.after(sb.cleanup)
    const result = sb.apply()
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.ok(sb.loaded().includes('com.rdegges.chezmoi'))
    assert.equal(sb.loaded().includes(HERDR_LABEL), role === 'agent', role)
  }
})

test('apply: homelab true -> false -> true: the watchdog is booted out (its plist file stays) and then loaded again', () => {
  const sb = applySandbox()
  const watchdog = 'com.rdegges.tailscale-watchdog'
  try {
    let r = sb.apply({}, { homelab: true })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), LEGACY_HOMELAB_LABELS)

    sb.resetCalls()
    r = sb.apply({}, { homelab: false })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), MANAGED)
    assert.match(r.stdout, /launch-agents: booting out com\.rdegges\.tailscale-watchdog \(no managed plist\)/)
    assert.match(r.stdout, /launch-agents: booting out com\.rdegges\.app-update \(no managed plist\)/)
    // chezmoi does not delete an ignored target, and launchd loads every plist
    // in ~/Library/LaunchAgents at login: hence the README's manual rm.
    assert.ok(existsSync(join(sb.agents, `${watchdog}.plist`)), 'the plist file was removed')

    sb.resetCalls()
    r = sb.apply({}, { homelab: true })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), LEGACY_HOMELAB_LABELS)
    assert.ok(sb.calls().includes(`bootstrap gui/${process.getuid()} ${join(sb.agents, `${watchdog}.plist`)}`), sb.calls().join('\n'))
  } finally {
    sb.cleanup()
  }
})

// The four combinations of `work` and `homelab`, each true or false: what
// .chezmoiignore lets chezmoi write, the loader's label list, and what the loader
// loads are the same set.
const FLAG_CASES = [false, true].flatMap((work) => [false, true].map((homelab) => ({ work, homelab })))

for (const flags of FLAG_CASES) {
  test(`apply: work ${flags.work}, homelab ${flags.homelab}: chezmoi writes exactly the plists the loader names, and the loader loads exactly those`, () => {
    const sb = applySandbox(flags)
    try {
      const r = sb.apply()
      assert.equal(r.status, 0, r.stdout + r.stderr)
      const labels = loaderLabels(renderLoader({ data: JSON.stringify({ chezmoi: { os: 'darwin' }, ...flags }) }))
      assert.deepEqual(labels, managedFor(flags))
      assert.deepEqual(readdirSync(sb.agents).sort(), labels.map((l) => `${l}.plist`).sort())
      assert.deepEqual(sb.loaded(), labels)
      assert.equal(labels.includes(SERVICE), !flags.work)
    } finally {
      sb.cleanup()
    }
  })
}

test('apply: work false -> true -> false: the server is booted out on the work flag (its plist file stays) and loaded again', () => {
  const sb = applySandbox()
  try {
    let r = sb.apply({}, { work: false })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), MANAGED)
    r = sb.apply({}, { work: true })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), LABELS)
    assert.match(r.stdout, /launch-agents: booting out com\.rdegges\.claude-remote-control \(no managed plist\)/)
    r = sb.apply({}, { work: false })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(sb.loaded(), MANAGED)
  } finally {
    sb.cleanup()
  }
})

// --- The homelab flag, from a real config file (tester additions) -------------------
//
// The tests above pass the flag with --override-data. These use the config file
// that `chezmoi init` really writes, as every existing Mac has it.

const promptOf = (key) => read('.chezmoi.toml.tmpl').match(new RegExp(`promptBoolOnce \\. "${key}" "([^"]+)"`))[1]

function configHome(toml) {
  const home = mkdtempSync(join(tmpdir(), 'launch-agents-cfg-'))
  mkdirSync(join(home, '.config', 'chezmoi'), { recursive: true })
  if (toml !== undefined) writeFileSync(join(home, '.config', 'chezmoi', 'chezmoi.toml'), toml)
  return home
}

test('upgrade path: a config written before the flag (no homelab key) applies with exit 0, only a warning, and does not manage the watchdog', () => {
  const home = configHome('[data]\n  work = false\n')
  const src = mkdtempSync(join(tmpdir(), 'launch-agents-src-'))
  try {
    // Only the config template: apply has nothing else to run.
    cpSync(join(SOURCE, '.chezmoi.toml.tmpl'), join(src, '.chezmoi.toml.tmpl'))
    const env = { PATH: process.env.PATH, HOME: home }
    const a = spawnSync('chezmoi', ['--source', src, '--destination', home, '--no-tty', 'apply'], { encoding: 'utf8', env })
    assert.ifError(a.error)
    assert.equal(a.status, 0, a.stderr)
    assert.match(a.stderr, /config file template has changed/)

    const m = spawnSync('chezmoi', ['--source', SOURCE, '--destination', home, 'managed', '--include=files'], { encoding: 'utf8', env })
    assert.equal(m.status, 0, m.stderr)
    const managed = m.stdout.split('\n')
    assert.ok(managed.includes('.cron/chezmoi-update.sh'), 'control: the other cron scripts are managed')
    assert.ok(!managed.includes('.cron/tailscale-watchdog.sh'), m.stdout)
    assert.ok(!managed.includes('.cron/app-update.sh'), m.stdout)
  } finally {
    rmSync(home, { recursive: true, force: true })
    rmSync(src, { recursive: true, force: true })
  }
})

for (const [answer, want] of [['true', 'true'], ['false', 'false']]) {
  test(`chezmoi init on a Mac whose config has work = true and no homelab key: answering ${answer} writes homelab = ${want} and keeps work = true`, () => {
    const home = configHome('[data]\n  work = true\n')
    const src = mkdtempSync(join(tmpdir(), 'launch-agents-src-'))
    try {
      cpSync(join(SOURCE, '.chezmoi.toml.tmpl'), join(src, '.chezmoi.toml.tmpl'))
      // promptBoolOnce asks only for the missing key; the work prompt is not answered.
      const r = spawnSync('chezmoi', ['init', '--source', src, '--no-tty', '--promptBool', `${promptOf('homelab')}=${answer}`], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: home },
        input: '',
      })
      assert.ifError(r.error)
      assert.equal(r.status, 0, r.stderr)
      const cfg = readFileSync(join(home, '.config', 'chezmoi', 'chezmoi.toml'), 'utf8')
      assert.match(cfg, /^\[data\]\n {2}work = true\n {2}homelab = (true|false)$/m)
      assert.equal(cfg.match(/^ {2}homelab = (\w+)$/m)[1], want)
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(src, { recursive: true, force: true })
    }
  })
}

// macOS ships these only in /usr/sbin or /sbin, and launchd's default PATH has
// neither. Before /usr/sbin:/sbin joined the shared PATH, the Remote Control
// wrapper could not run scutil (it failed every start); app-update and
// wait-for-network append /usr/sbin:/sbin themselves. This ties each tool a job
// calls bare (in a dot_cron script, its lib, or an agent's inline command) to a
// directory on the rendered PATH. It proves the PATH covers the tools listed
// here; it does not find a new sbin tool that is not on the list.
// Checked on macOS 27 with `env -i PATH=<plist PATH> /bin/sh -c 'command -v <tool>'`.
const SBIN_TOOLS = { ioreg: '/usr/sbin', sysctl: '/usr/sbin', scutil: '/usr/sbin', lsof: '/usr/sbin', networksetup: '/usr/sbin', pmset: '/usr/bin', route: '/sbin', ifconfig: '/sbin', ping: '/sbin' }
// A bare call: the tool name as a whole shell word, also inside $(...), `...`,
// or quotes, and at the end of a line. Not a path (/usr/sbin/ioreg) or a longer word.
const callsBare = (line, tool) => new RegExp(`(^|[\\s(|;&$\`"'])${tool}($|[\\s)|;&\`"'])`).test(line)

test('agents: the sbin-tool scan sees a bare call in every shell position, and not a path or a longer word', () => {
  for (const line of ['ioreg -c X', 'x=$(ioreg)', 'x=`ioreg`', 'run 30 ioreg -d 4', 'a | ioreg', 'ioreg', '"ioreg" -l', 'x=$(ioreg|head)'])
    assert.ok(callsBare(line, 'ioreg'), line)
  for (const line of ['/usr/sbin/ioreg -c X', 'ioregistry -c X', 'myioreg -c', 'ioreg_x=1'])
    assert.equal(callsBare(line, 'ioreg'), false, line)
})

test('agents: every macOS sbin tool a cron job calls is in a directory on the plist PATH', () => {
  const home = mkdtempSync(join(tmpdir(), 'launch-agents-'))
  try {
    const dirs = agentPath(home).split(':')
    const files = []
    for (const f of readdirSync(join(SOURCE, 'dot_cron'))) if (f.startsWith('executable_')) files.push(join('dot_cron', f))
    for (const f of readdirSync(join(SOURCE, 'dot_cron/lib'))) files.push(join('dot_cron/lib', f))
    // Inline commands launchd runs with this PATH (docker-prune, brew, ...).
    for (const f of readdirSync(join(SOURCE, AGENTS_DIR))) files.push(join(AGENTS_DIR, f))
    const used = new Set()
    for (const f of files) {
      for (const line of read(f).split('\n')) {
        if (line.trimStart().startsWith('#')) continue
        for (const tool of Object.keys(SBIN_TOOLS)) if (callsBare(line, tool)) used.add(tool)
      }
    }
    // The jobs this was found in still use these; if not, update the list.
    for (const t of ['ioreg', 'sysctl', 'scutil', 'route']) assert.ok(used.has(t), `no job calls ${t} any more; found: ${[...used].join(', ')}`)
    for (const t of used) assert.ok(dirs.includes(SBIN_TOOLS[t]), `${t} lives in ${SBIN_TOOLS[t]}, which is not on the plist PATH ${dirs.join(':')}`)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
