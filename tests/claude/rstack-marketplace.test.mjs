// rstack (github.com/rdegges/rstack), my personal skill registry:
// dot_claude/settings.json.tmpl declares the marketplace and enables its
// plugins, and run_after_install-rstack.sh.tmpl installs, updates and checks
// them on every apply.
//
// Run with tests/run-in-docker.sh (chezmoi, git, jq and the real `claude` CLI
// are needed: CLAUDE_BIN, else `claude` on PATH; without them the tests FAIL,
// they do not skip).
//
// What a pass proves:
// - only a legacy, non-homelab darwin render declares rstack (first key, with
//   autoUpdate) and enables write-like-me plus each valid name in
//   ~/.cron/rstack-plugins.txt, sorted and once each; a corrupt line is
//   dropped and the JSON stays valid; every other key equals the homelab
//   render. The homelab, agent, services (rendered directly, past
//   .chezmoiignore) and Linux renders have no "rstack" text and an empty hook,
//   and a real services apply writes no ~/.claude.
// - the rendered hook, run by bash (and by Apple's /bin/bash 3.2 on the macOS
//   runner) against a stub CLI, makes the expected calls in order, with HTTPS
//   forced, re-enables a disabled plugin, and on a failed fetch or update
//   writes the marker and exits 0. A missing claude writes the marker.
// - with the real current CLI in a throwaway HOME (no login, API base at a
//   closed port, git rewriting https://github.com/rdegges/rstack.git to a
//   local fixture), the hook registers the real github declaration, installs
//   and enables every fixture plugin, saves no session transcript, passes again
//   on a second run, installs a plugin pushed later, re-enables a disabled one,
//   writes the marker when the source is gone (and clears it when it is back),
//   and an unreachable source does not stop `claude -p` from starting.
// It says nothing about real GitHub credentials on a laptop (the marker shows
// those), managed settings on the work Mac, or whether a running session has
// loaded an update.

import { render, source } from '../roles/render.mjs'
import { testShells } from '../roles/shells.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SETTINGS = 'dot_claude/settings.json.tmpl'
const HOOK = 'run_after_install-rstack.sh.tmpl'
const LIST = '.cron/rstack-plugins.txt'
const MARKER = '.cron/logs/rstack.FAILED'
const ENTRY = { source: { source: 'github', repo: 'rdegges/rstack' }, autoUpdate: true }
const rstackIds = (settings) => Object.keys(settings.enabledPlugins).filter((id) => id.endsWith('@rstack'))

// Render a source file in a throwaway HOME, with ~/.cron/rstack-plugins.txt
// holding `list` when it is given.
function renderWith(file, data = {}, list) {
  const home = mkdtempSync(join(tmpdir(), 'rstack-render-'))
  try {
    if (list !== undefined) {
      mkdirSync(join(home, '.cron'))
      writeFileSync(join(home, LIST), list)
    }
    return render(file, data, home)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// --- render matrix -------------------------------------------------------------

for (const data of [{ work: false }, { work: true }]) {
  const name = 'legacy ' + JSON.stringify(data)

  test(`${name}: declares rstack first and, with no list file, enables only write-like-me`, () => {
    const settings = JSON.parse(renderWith(SETTINGS, data))
    assert.equal(Object.keys(settings.extraKnownMarketplaces)[0], 'rstack')
    assert.deepEqual(settings.extraKnownMarketplaces.rstack, ENTRY)
    assert.equal(Object.keys(settings.enabledPlugins)[0], 'write-like-me@rstack')
    assert.deepEqual(rstackIds(settings), ['write-like-me@rstack'])
    assert.equal(settings.enabledPlugins['write-like-me@rstack'], true)
  })

  test(`${name}: enables every name in the list file, sorted and once each`, () => {
    const settings = JSON.parse(renderWith(SETTINGS, data, 'zeta\nsecond\nwrite-like-me\nsecond\n'))
    assert.deepEqual(rstackIds(settings), ['second@rstack', 'write-like-me@rstack', 'zeta@rstack'])
    for (const id of rstackIds(settings)) assert.equal(settings.enabledPlugins[id], true)
  })

  test(`${name}: a list line that is not a plain name is dropped and the JSON stays valid`, () => {
    const bad = ['"x"y', 'Bad', '-lead', 'a b', '../x', 'x\r', 'x@evil', '', '{{ .chezmoi.os }}', 'x",\n"y']
    const text = renderWith(SETTINGS, data, ['second', ...bad].join('\n'))
    const settings = JSON.parse(text)
    assert.deepEqual(rstackIds(settings), ['second@rstack', 'write-like-me@rstack'])
    assert.equal(Object.keys(settings.enabledPlugins).filter((id) => !/^[a-z0-9-]+@[a-z0-9-]+$/.test(id)).length, 0)
  })

  test(`${name}: minus the rstack entries, the render deep-equals the homelab render`, () => {
    const legacy = JSON.parse(renderWith(SETTINGS, data, 'second\n'))
    const homelab = JSON.parse(renderWith(SETTINGS, { ...data, homelab: true }))
    delete legacy.extraKnownMarketplaces.rstack
    for (const id of rstackIds(legacy)) delete legacy.enabledPlugins[id]
    assert.deepEqual(legacy, homelab)
  })

  test(`${name}: the hook renders a bash script that parses`, () => {
    const hook = renderWith(HOOK, data)
    assert.ok(hook.startsWith('#!/bin/bash\n'), JSON.stringify(hook.slice(0, 40)))
    assert.doesNotMatch(hook, /\{\{|\}\}|<no value>/)
    const r = spawnSync('bash', ['-n'], { input: hook, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  })
}

for (const data of [{ homelab: true }, { role: 'agent' }, { role: 'services' }, { chezmoi: { os: 'linux' } }]) {
  test(`${JSON.stringify(data)}: settings have no rstack text and the hook renders empty, even with a list file`, () => {
    const text = renderWith(SETTINGS, data, 'second\n')
    JSON.parse(text)
    assert.doesNotMatch(text, /rstack/)
    assert.equal(renderWith(HOOK, data, 'second\n').trim(), '')
  })
}

for (const role of ['services', 'legacy']) {
  test(`a real apply --force as ${role} ${role === 'services' ? 'writes no ~/.claude' : 'writes the rstack entries'}`, (t) => {
    const home = mkdtempSync(join(tmpdir(), 'rstack-apply-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    execFileSync('chezmoi', ['-S', source, '-D', home, '--no-tty', '--override-data',
      JSON.stringify({ role, work: false, chezmoi: { os: 'darwin' } }), 'apply', '--force', '--exclude=scripts,externals'],
    { env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8' })
    if (role === 'services') {
      assert.equal(existsSync(join(home, '.claude')), false)
      return
    }
    const settings = JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'))
    assert.deepEqual(settings.extraKnownMarketplaces.rstack, ENTRY)
    assert.deepEqual(rstackIds(settings), ['write-like-me@rstack'])
  })
}

// --- the hook against a stub CLI -------------------------------------------------

// A stand-in for the claude CLI. $STATE/registered means the marketplace is
// registered, $STATE/plugins/<id> holds true or false (enabled), and the
// files fail-update and unreachable force a failure. Each call is logged with
// the two environment variables the hook sets.
const STUB = `#!/bin/bash
printf '%s|%s|%s\\n' "\${CLAUDE_CODE_PLUGIN_PREFER_HTTPS:-}" "\${CLAUDE_CODE_SYNC_PLUGIN_INSTALL:-}" "$*" >> "$CALLS"
case "$*" in
  "plugin marketplace list --json")
    if [ -e "$STATE/registered" ]; then printf '[{"name":"rstack","installLocation":"%s"}]\\n' "$STATE/clone"; else echo '[]'; fi ;;
  "--setting-sources user --no-session-persistence -p /usage")
    if [ "\${CLAUDE_CODE_SYNC_PLUGIN_INSTALL:-}" = 1 ] && [ ! -e "$STATE/unreachable" ]; then touch "$STATE/registered"; fi ;;
  "plugin marketplace update rstack")
    if [ ! -e "$STATE/registered" ] || [ -e "$STATE/unreachable" ]; then echo "Failed to update marketplace(s): rstack" >&2; exit 1; fi ;;
  "plugin list --json")
    printf '['; sep=
    for f in "$STATE"/plugins/*; do
      [ -e "$f" ] || continue
      printf '%s{"id":"%s","enabled":%s,"errors":null}' "$sep" "\${f##*/}" "$(cat "$f")"; sep=,
    done
    echo ']' ;;
  "plugin install "*"@rstack --scope user") echo true > "$STATE/plugins/$3" ;;
  "plugin enable "*)
    if [ "$(cat "$STATE/plugins/$3")" != false ]; then echo already_in_goal_state >&2; exit 1; fi
    echo true > "$STATE/plugins/$3" ;;
  "plugin update "*)
    if [ -e "$STATE/fail-update" ]; then echo "update broke for $3" >&2; exit 1; fi ;;
  *) echo "unexpected: $*" >&2; exit 99 ;;
esac
`

function stubSandbox(t, { claude = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'rstack-stub-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home dir')
  const state = join(base, 'state')
  mkdirSync(join(home, '.local/bin'), { recursive: true })
  mkdirSync(join(state, 'plugins'), { recursive: true })
  mkdirSync(join(state, 'clone/.claude-plugin'), { recursive: true })
  // Names the hook must drop: not strings, or not plain names.
  writeFileSync(join(state, 'clone/.claude-plugin/marketplace.json'), JSON.stringify({
    name: 'rstack',
    plugins: [{ name: 'write-like-me' }, { name: 'second' }, { name: 'Bad Name' }, { name: '../x' }, { name: 42 }, { name: null }, {}],
  }))
  if (claude) {
    writeFileSync(join(home, '.local/bin/claude'), STUB)
    chmodSync(join(home, '.local/bin/claude'), 0o755)
  }
  const script = join(base, 'install-rstack.sh')
  writeFileSync(script, renderWith(HOOK))
  const calls = join(base, 'calls')
  writeFileSync(calls, '')
  const read = (p) => (existsSync(join(home, p)) ? readFileSync(join(home, p), 'utf8') : null)
  return {
    state,
    // System PATH only: no real claude can stand in for the stub.
    run: (bash = 'bash') => {
      writeFileSync(calls, '')
      return spawnSync(bash, [script], { cwd: home, encoding: 'utf8', input: '', env: { HOME: home, PATH: '/usr/bin:/bin', CALLS: calls, STATE: state } })
    },
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    marker: () => read(MARKER),
    list: () => read(LIST),
  }
}

testShells('stub CLI: registers, installs, re-enables, and a failed fetch or update writes the marker and exits 0', (t, bash) => {
  const sb = stubSandbox(t)
  let r = sb.run(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.deepEqual(sb.calls(), [
    '1||plugin marketplace list --json',
    '1|1|--setting-sources user --no-session-persistence -p /usage',
    '1||plugin marketplace update rstack',
    '1||plugin marketplace list --json',
    '1||plugin list --json',
    '1||plugin install second@rstack --scope user',
    '1||plugin install write-like-me@rstack --scope user',
    '1||plugin list --json',
  ])
  assert.equal(sb.list(), 'second\nwrite-like-me\n')
  assert.equal(sb.marker(), null)
  assert.match(r.stdout, /^rstack: installed, enabled and current: second write-like-me$/m)

  writeFileSync(join(sb.state, 'plugins/second@rstack'), 'false\n')
  r = sb.run(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.deepEqual(sb.calls().slice(3), [
    '1||plugin list --json',
    '1||plugin enable second@rstack',
    '1||plugin update write-like-me@rstack',
    '1||plugin list --json',
  ])
  assert.ok(!sb.calls().some((c) => c.includes('-p /usage')), 'registered again')
  assert.equal(readFileSync(join(sb.state, 'plugins/second@rstack'), 'utf8'), 'true\n')
  assert.equal(sb.marker(), null)

  writeFileSync(join(sb.state, 'fail-update'), '')
  r = sb.run(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), /^\d{4}-\d\d-\d\d \d\d:\d\d rstack: update second@rstack failed\nupdate broke for second@rstack\n$/)
  rmSync(join(sb.state, 'fail-update'))

  writeFileSync(join(sb.state, 'unreachable'), '')
  r = sb.run(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: fetch failed: claude plugin marketplace update rstack\nFailed to update marketplace\(s\): rstack\n$/)
  assert.equal(sb.list(), 'second\nwrite-like-me\n')
  assert.ok(!sb.calls().some((c) => c.includes('install')), 'acted after a failed fetch')

  rmSync(join(sb.state, 'unreachable'))
  r = sb.run(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sb.marker(), null, 'a passing run must clear the marker')
})

test('stub CLI: no claude at ~/.local/bin/claude writes the marker and exits 0', (t) => {
  const sb = stubSandbox(t, { claude: false })
  const r = sb.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: .*\/home dir\/\.local\/bin\/claude not found\n$/)
  assert.deepEqual(sb.calls(), [])
})

// --- the hook against the real CLI ----------------------------------------------

function claudeBin() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN
  const r = spawnSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : undefined
}

// A throwaway HOME with the legacy settings render as user settings, the CLI
// at ~/.local/bin/claude, and a git config that sends the exact URL the CLI
// clones for the github declaration to a local bare fixture repository. Every
// other github.com URL (the other declared marketplaces) goes to a missing
// path, so no run reaches the network.
function cliSandbox(t, plugins = ['write-like-me', 'second']) {
  const bin = claudeBin()
  assert.ok(bin, 'real claude CLI not found: set CLAUDE_BIN or put claude on PATH')
  const root = mkdtempSync(join(tmpdir(), 'rstack-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  const work = join(root, 'fixture')
  const bare = join(root, 'fixture.git')
  mkdirSync(join(home, '.local/bin'), { recursive: true })
  mkdirSync(join(home, '.claude'))
  symlinkSync(bin, join(home, '.local/bin/claude'))
  writeFileSync(join(home, '.gitconfig'), `[url "file://${bare}"]\n\tinsteadOf = https://github.com/rdegges/rstack.git\n` +
    `[url "file://${root}/nowhere/"]\n\tinsteadOf = https://github.com/\n`)
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    // Any API call dies locally: this probe must never reach a model.
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    // The settings put sessions in bypass mode, which the CLI refuses as root.
    ...(process.getuid?.() === 0 && { IS_SANDBOX: '1' }),
  }
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { env, encoding: 'utf8' })
  const publish = (names) => {
    for (const name of names) {
      mkdirSync(join(work, 'plugins', name, '.claude-plugin'), { recursive: true })
      mkdirSync(join(work, 'plugins', name, 'skills', name), { recursive: true })
      writeFileSync(join(work, 'plugins', name, '.claude-plugin/plugin.json'), JSON.stringify({ name, description: 'fixture' }))
      writeFileSync(join(work, 'plugins', name, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: fixture\n---\nfixture\n`)
    }
    mkdirSync(join(work, '.claude-plugin'), { recursive: true })
    writeFileSync(join(work, '.claude-plugin/marketplace.json'), JSON.stringify({
      name: 'rstack', owner: { name: 'fixture' },
      plugins: names.map((name) => ({ name, source: `./plugins/${name}`, description: 'fixture' })),
    }))
  }
  mkdirSync(work)
  publish(plugins)
  git('-C', work, 'init', '-q')
  git('-C', work, 'add', '-A')
  git('-C', work, 'commit', '-qm', 'fixture')
  git('clone', '-q', '--bare', work, bare)
  writeFileSync(join(home, '.claude/settings.json'), render(SETTINGS, {}, home))
  const script = join(root, 'install-rstack.sh')
  writeFileSync(script, render(HOOK, {}, home))
  const read = (p) => (existsSync(join(home, p)) ? readFileSync(join(home, p), 'utf8') : null)
  const claude = (...args) => {
    const r = spawnSync(join(home, '.local/bin/claude'), args, { cwd: home, env, encoding: 'utf8', input: '', timeout: 120_000 })
    assert.ifError(r.error)
    return r
  }
  return {
    home,
    env,
    run: () => {
      const r = spawnSync('bash', [script], { cwd: home, env, encoding: 'utf8', input: '', timeout: 900_000 })
      assert.ifError(r.error)
      return r
    },
    claude,
    // The rstack plugins as `claude plugin list --json` reports them.
    plugins: () => {
      const r = claude('plugin', 'list', '--json')
      assert.equal(r.status, 0, r.stderr)
      return Object.fromEntries(JSON.parse(r.stdout).filter((p) => p.id.endsWith('@rstack')).map((p) => [p.id, { enabled: p.enabled, errors: (p.errors ?? []).length }]))
    },
    push: (names) => {
      publish(names)
      git('-C', work, 'add', '-A')
      git('-C', work, 'commit', '-qm', 'update')
      git('-C', work, 'push', '-q', bare, 'HEAD:main')
    },
    lose: () => renameSync(bare, bare + '.gone'),
    restore: () => renameSync(bare + '.gone', bare),
    marker: () => read(MARKER),
    list: () => read(LIST),
    settings: () => JSON.parse(read('.claude/settings.json')),
  }
}

const ok = { enabled: true, errors: 0 }
const files = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => join(e.parentPath, e.name)) : [])

test('real CLI: the first run installs and enables both plugins from the github declaration; a second run passes', (t) => {
  const sb = cliSandbox(t)
  let r = sb.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sb.marker(), null, sb.marker())
  assert.deepEqual(sb.plugins(), { 'second@rstack': ok, 'write-like-me@rstack': ok })
  assert.equal(sb.list(), 'second\nwrite-like-me\n')
  const markets = JSON.parse(sb.claude('plugin', 'marketplace', 'list', '--json').stdout)
  assert.deepEqual(markets.filter((m) => m.name === 'rstack').map((m) => [m.source, m.repo]), [['github', 'rdegges/rstack']])
  // The registration did not rewrite the chezmoi-owned declaration.
  assert.deepEqual(sb.settings().extraKnownMarketplaces.rstack, ENTRY)
  assert.deepEqual(files(join(sb.home, '.claude/projects')), [], 'a session transcript was saved')

  r = sb.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sb.marker(), null, sb.marker())
  assert.match(r.stdout, /^rstack: installed, enabled and current: second write-like-me$/m)
  assert.deepEqual(sb.plugins(), { 'second@rstack': ok, 'write-like-me@rstack': ok })
})

test('real CLI: a plugin pushed to rstack is installed on the next run, and the next render enables it', (t) => {
  const sb = cliSandbox(t)
  assert.equal(sb.run().status, 0)
  sb.push(['write-like-me', 'second', 'third'])
  const r = sb.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sb.marker(), null, sb.marker())
  assert.deepEqual(sb.plugins(), { 'second@rstack': ok, 'third@rstack': ok, 'write-like-me@rstack': ok })
  assert.equal(sb.list(), 'second\nthird\nwrite-like-me\n')
  assert.deepEqual(rstackIds(JSON.parse(render(SETTINGS, {}, sb.home))), ['second@rstack', 'third@rstack', 'write-like-me@rstack'])
})

test('real CLI: a disabled plugin is enabled again', (t) => {
  const sb = cliSandbox(t)
  assert.equal(sb.run().status, 0)
  assert.equal(sb.claude('plugin', 'disable', 'second@rstack').status, 0)
  assert.equal(sb.plugins()['second@rstack'].enabled, false, 'cannot evaluate: the plugin did not disable')
  const r = sb.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sb.marker(), null, sb.marker())
  assert.deepEqual(sb.plugins(), { 'second@rstack': ok, 'write-like-me@rstack': ok })
})

test('real CLI: a source lost after install writes a marker that names the fetch, exits 0, keeps the list; back again clears it', (t) => {
  const sb = cliSandbox(t)
  assert.equal(sb.run().status, 0)
  const list = sb.list()
  sb.lose()
  let r = sb.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: fetch failed: claude plugin marketplace update rstack\n/)
  assert.equal(sb.list(), list)
  sb.restore()
  r = sb.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sb.marker(), null, sb.marker())
})

// The startup milestone is a debug-log line that `claude -p` writes once the
// session has started. The control is a HOME where the hook passed.
const MILESTONE = 'session.start: raised'
function startup(sb) {
  const log = join(sb.home, 'startup.log')
  const r = sb.claude('--no-session-persistence', '--debug-file', log, '-p', 'ok')
  return { status: r.status, reached: existsSync(log) && readFileSync(log, 'utf8').includes(MILESTONE) }
}

test('real CLI: a source unreachable before install writes the marker, and claude -p still starts like a control', (t) => {
  const control = cliSandbox(t)
  assert.equal(control.run().status, 0)
  const before = startup(control)
  assert.ok(before.reached, `cannot evaluate: the control run never logged "${MILESTONE}"`)

  const sb = cliSandbox(t)
  sb.lose()
  const r = sb.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: fetch failed: claude plugin marketplace update rstack\n/)
  assert.equal(sb.list(), null)
  assert.deepEqual(startup(sb), before)
})
