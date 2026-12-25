// rstack (github.com/rdegges/rstack), my personal skill registry:
// .chezmoitemplates/claude-settings.json declares the marketplace and enables its
// plugins, and run_after_install-rstack.sh.tmpl installs, updates and checks
// them on every apply.
//
// Run with tests/run-in-docker.sh (chezmoi, git, jq and the real `claude` CLI
// are needed: CLAUDE_BIN, else `claude` on PATH; without them the tests FAIL,
// they do not skip).
//
// What a pass proves:
// - only a legacy, non-homelab darwin render declares rstack (first key, main
//   branch, autoUpdate) and enables write-like-me plus each valid name in
//   ~/.cron/rstack-plugins.txt, sorted and once each; a corrupt line is
//   dropped and the JSON stays valid; a list file that is a directory, a FIFO
//   or not readable by everyone renders only write-like-me and does not fail;
//   every other key equals the homelab render. The homelab, agent, services
//   (rendered directly, past .chezmoiignore) and Linux renders have no
//   "rstack" text and an empty hook, and a real services apply writes no
//   ~/.claude.
// - the rendered hook, run by bash (and by Apple's /bin/bash 3.2 on the macOS
//   runner) against a stub CLI, makes the expected calls in order, at user
//   scope, with HTTPS forced and CLAUDE_CONFIG_DIR unset; waits one apply for a
//   new plugin; re-enables a disabled plugin; and writes the marker and exits
//   0 on: a failed fetch or update, a failed marketplace list or
//   registration, a wrong or doubled rstack registration, any catalog entry it
//   cannot accept (it publishes nothing then), a published name that
//   settings.json does not enable, no claude, and no timeout command.
// - with the real current CLI in a throwaway HOME (no login, git rewriting
//   https://github.com/rdegges/rstack.git to a local fixture), the hook
//   registers the real github declaration at main (not the default branch),
//   replaces a competing registration, installs every fixture plugin at user
//   scope with chezmoi as the only writer of settings.json, saves no session
//   transcript, makes no model request (a recording API server sees none,
//   while a plain prompt reaches it), installs a plugin pushed later, updates
//   a plugin whose version changes (and keeps the cache while it does not),
//   installs at user scope next to a project-scope install, re-enables a
//   disabled plugin, writes the marker when the source is gone (and clears it
//   when it is back), and an unreachable source does not stop `claude -p` from
//   starting. Real non-forced `chezmoi apply` runs with the hook converge with
//   no prompt.
// It says nothing about real GitHub credentials on a laptop (the marker shows
// those), managed settings on the work Mac, or whether a running session has
// loaded an update.

import { render, source } from '../roles/render.mjs'
import { testShells } from '../roles/shells.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SETTINGS = '.chezmoitemplates/claude-settings.json'
const HOOK = 'run_after_install-rstack.sh.tmpl'
const LIST = '.cron/rstack-plugins.txt'
const MARKER = '.cron/logs/rstack.FAILED'
const ENTRY = { source: { source: 'github', repo: 'rdegges/rstack', ref: 'main' }, autoUpdate: true }
const rstackIds = (settings) => Object.keys(settings.enabledPlugins).filter((id) => id.endsWith('@rstack'))

// Render a source file in a throwaway HOME, with ~/.cron/rstack-plugins.txt
// holding `list` (mode 0644) when it is given.
function renderWith(file, data = {}, list) {
  const home = mkdtempSync(join(tmpdir(), 'rstack-render-'))
  try {
    if (list !== undefined) {
      mkdirSync(join(home, '.cron'))
      writeFileSync(join(home, LIST), list)
      chmodSync(join(home, LIST), 0o644)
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
    // Once the file is read it is the whole set: no write-like-me seed.
    assert.deepEqual(rstackIds(settings), ['second@rstack'])
    assert.equal(Object.keys(settings.enabledPlugins).filter((id) => !/^[a-z0-9-]+@[a-z0-9-]+$/.test(id)).length, 0)
  })

  test(`${name}: minus the rstack entries, the render deep-equals the homelab render`, () => {
    const legacy = JSON.parse(renderWith(SETTINGS, data, 'second\n'))
    const homelab = JSON.parse(renderWith(SETTINGS, { ...data, homelab: true }))
    delete legacy.extraKnownMarketplaces.rstack
    for (const id of rstackIds(legacy)) delete legacy.enabledPlugins[id]
    assert.deepEqual(legacy, homelab)
  })

  // Byte-level, not only deep-equal: key order and formatting outside the
  // rstack lines are the same as on every other machine.
  test(`${name}: minus the rstack lines, the render text equals the homelab render text`, () => {
    const legacy = renderWith(SETTINGS, data, 'second\n').split('\n').filter((l) => !/rstack/.test(l)).join('\n')
    assert.equal(legacy, renderWith(SETTINGS, { ...data, homelab: true }))
  })

  test(`${name}: the hook renders a bash script that parses`, () => {
    const hook = renderWith(HOOK, data)
    assert.ok(hook.startsWith('#!/bin/bash\n'), JSON.stringify(hook.slice(0, 40)))
    assert.doesNotMatch(hook, /\{\{|\}\}|<no value>/)
    const r = spawnSync('bash', ['-n'], { input: hook, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  })
}

// The template runs before the hook, so a bad list file must not stop it. The
// render is bounded: a read of a FIFO would block.
for (const [kind, make] of [
  ['a directory', (path) => mkdirSync(path)],
  ['a FIFO', (path) => execFileSync('mkfifo', [path])],
  ['a file with mode 000', (path) => { writeFileSync(path, 'second\n'); chmodSync(path, 0) }],
  ['a file with mode 600', (path) => { writeFileSync(path, 'second\n'); chmodSync(path, 0o600) }],
]) {
  test(`a list file that is ${kind} renders only write-like-me and does not fail`, (t) => {
    const home = mkdtempSync(join(tmpdir(), 'rstack-render-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    mkdirSync(join(home, '.cron'))
    make(join(home, LIST))
    const r = spawnSync('chezmoi', ['--source', source, '--destination', home, '--override-data',
      JSON.stringify({ work: false, chezmoi: { os: 'darwin' } }), 'execute-template', '--file', join(source, SETTINGS)],
    { encoding: 'utf8', timeout: 30_000, env: { HOME: home, PATH: process.env.PATH } })
    assert.ifError(r.error)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(rstackIds(JSON.parse(r.stdout)), ['write-like-me@rstack'])
  })
}

test('list lines with unicode, padding or control characters are dropped', () => {
  const bad = ['café', 'ｓecond', 'second ', ' second', 'second\t', ' second', 'sec​ond', 'second\u0000', 'ß']
  const settings = JSON.parse(renderWith(SETTINGS, {}, ['third', ...bad].join('\n')))
  assert.deepEqual(rstackIds(settings), ['third@rstack'])
})

// The template reads at most 64 KiB; one byte more renders only write-like-me.
// A file it reads is the whole set (second and the long f line), with no seed.
for (const [size, want] of [[65536, true], [65537, false]]) {
  test(`a ${size}-byte list file ${want ? 'is read' : 'is ignored'}`, () => {
    const text = 'second\n' + 'f'.repeat(size - 8) + '\n'
    assert.equal(Buffer.byteLength(text), size)
    const ids = rstackIds(JSON.parse(renderWith(SETTINGS, {}, text)))
    assert.equal(ids.includes('second@rstack'), want, ids.join(' ').slice(0, 200))
    assert.equal(ids.length, want ? 2 : 1)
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
// registered ($STATE/markets replaces the whole list), $STATE/plugins/<id>
// holds true or false (enabled at user scope), $STATE/unreachable breaks the
// source, $STATE/plugin-list replaces the whole `plugin list --json` output,
// and $STATE/fail-<step> makes a step print that file and exit 3. Each
// call is logged with the environment that the hook sets.
const STUB = `#!/bin/bash
printf '%s|%s|%s|%s\\n' "\${CLAUDE_CODE_PLUGIN_PREFER_HTTPS:-}" "\${CLAUDE_CODE_SYNC_PLUGIN_INSTALL:-}" "\${CLAUDE_CONFIG_DIR-unset}" "$*" >> "$CALLS"
fails() { if [ -e "$STATE/fail-$1" ]; then cat "$STATE/fail-$1" >&2; exit 3; fi; }
case "$*" in
  "plugin marketplace list --json")
    fails list
    if [ -e "$STATE/markets" ]; then cat "$STATE/markets"
    elif [ -e "$STATE/registered" ]; then printf '[{"name":"rstack","source":"github","repo":"rdegges/rstack","ref":"main","installLocation":"%s"}]\\n' "$STATE/clone"
    else echo '[]'; fi ;;
  "--setting-sources user --no-session-persistence -p /usage")
    fails register
    if [ "\${CLAUDE_CODE_SYNC_PLUGIN_INSTALL:-}" = 1 ] && [ ! -e "$STATE/unreachable" ]; then touch "$STATE/registered"; fi ;;
  "plugin marketplace update rstack")
    if [ ! -e "$STATE/registered" ] || [ -e "$STATE/unreachable" ]; then echo "Failed to update marketplace(s): rstack" >&2; exit 1; fi ;;
  "plugin list --json")
    fails plugins
    if [ -e "$STATE/plugin-list" ]; then cat "$STATE/plugin-list"; exit 0; fi
    printf '['; sep=
    for f in "$STATE"/plugins/*; do
      [ -e "$f" ] || continue
      printf '%s{"id":"%s","scope":"user","enabled":%s}' "$sep" "\${f##*/}" "$(cat "$f")"; sep=,
    done
    echo ']' ;;
  "plugin install "*"@rstack --scope user") fails install; echo true > "$STATE/plugins/$3" ;;
  "plugin enable "*"@rstack --scope user")
    if [ "$(cat "$STATE/plugins/$3")" != false ]; then echo already_in_goal_state >&2; exit 1; fi
    echo true > "$STATE/plugins/$3" ;;
  "plugin update "*"@rstack --scope user") fails update ;;
  *) echo "unexpected: $*" >&2; exit 99 ;;
esac
`

// gtimeout stand-in: the macOS runner has no timeout command.
const SHIM = '#!/bin/bash\n[ "$1 $2 $3" = "-k 5 120" ] || { echo "bad timeout arguments: $*" >&2; exit 98; }\nshift 3\nexec "$@"\n'

function stubSandbox(t, { claude = true, plugins } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'rstack-stub-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home dir')
  const state = join(base, 'state')
  const bin = join(base, 'bin')
  mkdirSync(join(home, '.local/bin'), { recursive: true })
  mkdirSync(join(home, '.claude'))
  mkdirSync(join(state, 'plugins'), { recursive: true })
  mkdirSync(join(state, 'clone/.claude-plugin'), { recursive: true })
  mkdirSync(bin)
  writeFileSync(join(bin, 'gtimeout'), SHIM, { mode: 0o755 })
  const catalog = (list) => writeFileSync(join(state, 'clone/.claude-plugin/marketplace.json'), JSON.stringify({ name: 'rstack', plugins: list }))
  catalog(plugins ?? [{ name: 'write-like-me' }, { name: 'second' }])
  if (claude) writeFileSync(join(home, '.local/bin/claude'), STUB, { mode: 0o755 })
  const script = join(base, 'install-rstack.sh')
  writeFileSync(script, renderWith(HOOK))
  const calls = join(base, 'calls')
  writeFileSync(calls, '')
  const read = (p) => (existsSync(join(home, p)) ? readFileSync(join(home, p), 'utf8') : null)
  const run = (bash = 'bash', env = {}) => {
    writeFileSync(calls, '')
    // System PATH only, plus the shim: no real claude can stand in for the stub.
    return spawnSync(bash, [script], { cwd: base, encoding: 'utf8', input: '', env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, CALLS: calls, STATE: state, ...env } })
  }
  return {
    home, state, bin, catalog, run,
    // What chezmoi does before the hook: render settings.json from the list file.
    apply: (bash, env) => {
      writeFileSync(join(home, '.claude/settings.json'), render(SETTINGS, {}, home))
      return run(bash, env)
    },
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    marker: () => read(MARKER),
    list: () => read(LIST),
  }
}

const UNSET = (call) => '1||unset|' + call

testShells('stub CLI: registers, waits one apply for a new plugin, re-enables, and a failed fetch or update writes the marker and exits 0', (t, bash) => {
  const sb = stubSandbox(t)
  let r = sb.apply(bash, { CLAUDE_CONFIG_DIR: join(sb.home, 'elsewhere') })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.deepEqual(sb.calls(), [
    UNSET('plugin marketplace list --json'),
    '1|1|unset|--setting-sources user --no-session-persistence -p /usage',
    UNSET('plugin marketplace list --json'),
    UNSET('plugin marketplace update rstack'),
    UNSET('plugin list --json'),
    UNSET('plugin install write-like-me@rstack --scope user'),
    UNSET('plugin list --json'),
  ])
  assert.equal(sb.list(), 'second\nwrite-like-me\n')
  assert.equal(sb.marker(), null)
  assert.match(r.stdout, /^rstack: new, installed on the next apply: second$/m)

  r = sb.apply(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.deepEqual(sb.calls().slice(2), [
    UNSET('plugin list --json'),
    UNSET('plugin install second@rstack --scope user'),
    UNSET('plugin update write-like-me@rstack --scope user'),
    UNSET('plugin list --json'),
  ])
  assert.match(r.stdout, /^rstack: installed, enabled and current: second write-like-me$/m)
  assert.doesNotMatch(r.stdout, /next apply/)

  writeFileSync(join(sb.state, 'plugins/second@rstack'), 'false\n')
  r = sb.apply(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.deepEqual(sb.calls().slice(2), [
    UNSET('plugin list --json'),
    UNSET('plugin enable second@rstack --scope user'),
    UNSET('plugin update write-like-me@rstack --scope user'),
    UNSET('plugin list --json'),
  ])
  assert.equal(readFileSync(join(sb.state, 'plugins/second@rstack'), 'utf8'), 'true\n')
  assert.equal(sb.marker(), null)

  writeFileSync(join(sb.state, 'fail-update'), 'update broke\n')
  r = sb.apply(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), /^\d{4}-\d\d-\d\d \d\d:\d\d rstack: update second@rstack failed\nupdate broke\n$/)
  rmSync(join(sb.state, 'fail-update'))

  writeFileSync(join(sb.state, 'unreachable'), '')
  r = sb.apply(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: fetch failed: claude plugin marketplace update rstack\nFailed to update marketplace\(s\): rstack\n$/)
  assert.equal(sb.list(), 'second\nwrite-like-me\n')
  assert.ok(!sb.calls().some((c) => c.includes('install')), 'acted after a failed fetch')

  rmSync(join(sb.state, 'unreachable'))
  r = sb.apply(bash)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sb.marker(), null, 'a passing run must clear the marker')
})

test('stub CLI: no claude at ~/.local/bin/claude writes the marker and exits 0', (t) => {
  const sb = stubSandbox(t, { claude: false })
  const r = sb.apply()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: .*\/home dir\/\.local\/bin\/claude not found\n$/)
  assert.deepEqual(sb.calls(), [])
})

test('stub CLI: no gtimeout or timeout on PATH writes the marker and runs no claude call', (t) => {
  const sb = stubSandbox(t)
  const bin = join(sb.home, 'no-timeout-bin')
  mkdirSync(bin)
  for (const tool of ['date', 'mkdir', 'tail', 'jq', 'mktemp', 'rm', 'cat']) {
    const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim()
    assert.ok(found, `${tool} is missing`)
    symlinkSync(found, join(bin, tool))
  }
  writeFileSync(join(sb.home, '.claude/settings.json'), render(SETTINGS, {}, sb.home))
  const r = spawnSync('/bin/bash', [join(sb.home, '..', 'install-rstack.sh')], {
    encoding: 'utf8', input: '', env: { HOME: sb.home, PATH: bin, CALLS: join(sb.home, '..', 'calls'), STATE: sb.state },
  })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: neither gtimeout nor timeout is on PATH/)
  assert.deepEqual(sb.calls(), [])
})

// Each case: what to break, then the start of the marker line and text that
// the marker must also hold. Nothing is published, nothing is installed.
const repo = (extra) => JSON.stringify([{ name: 'rstack', source: 'github', repo: 'rdegges/rstack', ref: 'main', installLocation: '@CLONE@', ...extra }])
for (const [name, setup, step, detail] of [
  ['marketplace list fails', (sb) => writeFileSync(join(sb.state, 'fail-list'), 'list broke\n'), 'claude plugin marketplace list failed', /list broke/],
  ['registration fails', (sb) => writeFileSync(join(sb.state, 'fail-register'), 'register broke\n'), 'register failed: claude -p /usage', /register broke/],
  ['rstack points at another repository', (sb) => sb.markets(repo({ repo: 'evil/rstack' })), 'rstack is not registered once as github rdegges/rstack at main', /evil\/rstack/],
  ['rstack follows another branch', (sb) => sb.markets(repo({ ref: 'dev' })), 'rstack is not registered once as github rdegges/rstack at main', /"ref":"dev"/],
  ['rstack follows the default branch', (sb) => sb.markets(repo({ ref: undefined })), 'rstack is not registered once as github rdegges/rstack at main', /rdegges\/rstack/],
  ['rstack is registered twice', (sb) => sb.markets(JSON.stringify([...JSON.parse(repo()), ...JSON.parse(repo())])), 'rstack is not registered once as github rdegges/rstack at main', /\},\{/],
  ['a catalog entry is not an object', (sb) => sb.catalog([{ name: 'first' }, 42, { name: 'last' }]), 'rstack lists a plugin that this script does not accept', /unsupported plugin entry: 42/],
  ['a catalog entry has no name', (sb) => sb.catalog([{ name: 'first' }, { source: './x' }]), 'rstack lists a plugin that this script does not accept', /unsupported plugin entry: \{"source":"\.\/x"\}/],
  ['a catalog name is not a plain name', (sb) => sb.catalog([{ name: 'first' }, { name: 'Review_Tools' }]), 'rstack lists a plugin that this script does not accept', /unsupported plugin entry: \{"name":"Review_Tools"\}/],
  ['a catalog name ends in a newline', (sb) => sb.catalog([{ name: 'first\n' }]), 'rstack lists a plugin that this script does not accept', /unsupported plugin entry/],
  ['a catalog name is listed twice', (sb) => sb.catalog([{ name: 'first' }, { name: 'first' }]), 'rstack lists a plugin that this script does not accept', /duplicate plugin names: first/],
  ['the catalog lists no plugins', (sb) => sb.catalog([]), 'rstack lists a plugin that this script does not accept', /plugins is not a list with entries/],
]) {
  test(`stub CLI: ${name}: marker, exit 0, nothing published or installed`, (t) => {
    const sb = stubSandbox(t)
    sb.markets = (text) => {
      writeFileSync(join(sb.state, 'registered'), '')
      writeFileSync(join(sb.state, 'markets'), text.replaceAll('@CLONE@', join(sb.state, 'clone')))
    }
    setup(sb)
    const r = sb.apply()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const marker = sb.marker()
    assert.ok(marker?.includes(` rstack: ${step}`), marker)
    assert.match(marker, detail)
    assert.equal(sb.list(), null)
    assert.ok(!sb.calls().some((c) => / (install|enable|update) .*@rstack/.test(c)), sb.calls().join('\n'))
    // A failed list is not an empty one: nothing may register.
    if (name === 'marketplace list fails') assert.ok(!sb.calls().some((c) => c.includes('-p /usage')), 'registered after a failed list')
  })
}

test('stub CLI: a published name that settings.json still does not enable writes the marker', (t) => {
  const sb = stubSandbox(t)
  assert.equal(sb.apply().status, 0)
  assert.equal(sb.list(), 'second\nwrite-like-me\n')
  // The next hook run without the apply in between (chezmoi skipped settings.json).
  const r = sb.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: second@rstack is in .*rstack-plugins\.txt but .*settings\.json does not enable it; run chezmoi apply\n$/)
})

// More fail() call sites, each before the list file is written: marker, exit
// 0, nothing published, no install, enable or update.
for (const [name, setup, step, detail] of [
  ['marketplace list prints an object', (sb) => sb.markets('{}'), 'claude plugin marketplace list printed no list', /\{\}/],
  ['marketplace list prints no JSON', (sb) => sb.markets('Error: not json'), 'claude plugin marketplace list printed no list', /not json/],
  ['the clone has no marketplace.json', (sb) => rmSync(join(sb.state, 'clone/.claude-plugin/marketplace.json')), 'rstack lists a plugin that this script does not accept', /marketplace\.json/],
  ['marketplace.json is not JSON', (sb) => writeFileSync(join(sb.state, 'clone/.claude-plugin/marketplace.json'), '{"plugins": ['), 'rstack lists a plugin that this script does not accept', /./],
  ['plugins is an object, not a list', (sb) => writeFileSync(join(sb.state, 'clone/.claude-plugin/marketplace.json'), '{"plugins": {"name": "x"}}'), 'rstack lists a plugin that this script does not accept', /plugins is not a list/],
  ['a catalog name is unicode', (sb) => sb.catalog([{ name: 'first' }, { name: 'café' }]), 'rstack lists a plugin that this script does not accept', /unsupported plugin entry/],
  ['a catalog name is a shell glob', (sb) => sb.catalog([{ name: 'first' }, { name: '*' }]), 'rstack lists a plugin that this script does not accept', /unsupported plugin entry: \{"name":"\*"\}/],
]) {
  test(`stub CLI: ${name}: marker, exit 0, nothing published or installed`, (t) => {
    const sb = stubSandbox(t)
    sb.markets = (text) => {
      writeFileSync(join(sb.state, 'registered'), '')
      writeFileSync(join(sb.state, 'markets'), text)
    }
    setup(sb)
    const r = sb.apply()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const marker = sb.marker()
    assert.ok(marker?.includes(` rstack: ${step}`), marker)
    assert.match(marker, detail)
    assert.equal(sb.list(), null)
    assert.ok(!sb.calls().some((c) => / (install|enable|update) .*@rstack/.test(c)), sb.calls().join('\n'))
  })
}

// fail() call sites after the list file is written: marker, exit 0, and the
// run never reports success.
const pluginList = (sb, entries) => writeFileSync(join(sb.state, 'plugin-list'), JSON.stringify(entries))
for (const [name, setup, step, detail] of [
  ['plugin list fails', (sb) => writeFileSync(join(sb.state, 'fail-plugins'), 'plugins broke\n'), 'claude plugin list failed', /plugins broke/],
  ['an install fails', (sb) => writeFileSync(join(sb.state, 'fail-install'), 'install broke\n'), 'install write-like-me@rstack failed', /install broke/],
  ['two user-scope entries for one plugin', (sb) => pluginList(sb, [{ id: 'write-like-me@rstack', scope: 'user', enabled: true }, { id: 'write-like-me@rstack', scope: 'user', enabled: true }]),
    'claude plugin list shows write-like-me@rstack at user scope in an unexpected state: duplicate', /duplicate/],
  ['enabled is not a boolean', (sb) => pluginList(sb, [{ id: 'write-like-me@rstack', scope: 'user', enabled: null }]),
    'claude plugin list shows write-like-me@rstack at user scope in an unexpected state: null', /null/],
  ['the plugin reports load errors after the update', (sb) => pluginList(sb, [{ id: 'write-like-me@rstack', scope: 'user', enabled: true, errors: ['manifest broke'] }]),
    'write-like-me@rstack is not installed and enabled at user scope', /manifest broke/],
  ['settings.json is missing', (sb) => { sb.noRender = true; rmSync(join(sb.home, '.claude/settings.json'), { force: true }) }, 'cannot read ', /settings\.json/],
  ['settings.json is not JSON', (sb) => { sb.noRender = true; writeFileSync(join(sb.home, '.claude/settings.json'), '{"enabledPlugins": ') }, 'cannot read ', /./],
]) {
  test(`stub CLI: ${name}: marker, exit 0, no success line`, (t) => {
    const sb = stubSandbox(t)
    setup(sb)
    const r = sb.noRender ? sb.run() : sb.apply()
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const marker = sb.marker()
    assert.ok(marker?.includes(` rstack: ${step}`), marker)
    assert.match(marker, detail)
    assert.doesNotMatch(r.stdout, /installed, enabled and current/)
  })
}

test('stub CLI: a list path that is a directory writes the marker and leaves the directory alone', (t) => {
  const sb = stubSandbox(t)
  mkdirSync(join(sb.home, LIST), { recursive: true })
  const r = sb.apply()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: .*rstack-plugins\.txt is a directory\n$/)
  assert.deepEqual(readdirSync(join(sb.home, LIST)), [])
  assert.ok(!sb.calls().some((c) => / (install|enable|update) .*@rstack/.test(c)), sb.calls().join('\n'))
})

test('stub CLI: no jq on PATH writes the marker and runs no claude call', (t) => {
  const sb = stubSandbox(t)
  const bin = join(sb.home, 'no-jq-bin')
  mkdirSync(bin)
  for (const tool of ['date', 'mkdir', 'tail', 'mktemp', 'rm', 'cat']) {
    const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim()
    assert.ok(found, `${tool} is missing`)
    symlinkSync(found, join(bin, tool))
  }
  symlinkSync(join(sb.bin, 'gtimeout'), join(bin, 'gtimeout'))
  writeFileSync(join(sb.home, '.claude/settings.json'), render(SETTINGS, {}, sb.home))
  const r = spawnSync('/bin/bash', [join(sb.home, '..', 'install-rstack.sh')], {
    encoding: 'utf8', input: '', env: { HOME: sb.home, PATH: bin, CALLS: join(sb.home, '..', 'calls'), STATE: sb.state },
  })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: jq not found on PATH\n$/)
  assert.deepEqual(sb.calls(), [])
})

test('stub CLI: an unchanged second run is idempotent: same list, same calls, no marker', (t) => {
  const sb = stubSandbox(t)
  sb.apply()
  sb.apply()
  const list = sb.list()
  let r = sb.apply()
  assert.equal(r.status, 0)
  const calls = sb.calls()
  r = sb.apply()
  assert.equal(r.status, 0)
  assert.equal(sb.list(), list)
  assert.deepEqual(sb.calls(), calls)
  assert.equal(sb.marker(), null)
})

// Invariant: a run that passes (no marker, success line) leaves no rstack
// plugin that settings.json enables uninstalled. The template always enables
// write-like-me@rstack, so a registry that stops listing it leaves an enabled
// plugin that nothing installs or reports.
test('stub CLI: a passing run leaves every @rstack plugin that settings.json enables installed, even when rstack drops write-like-me', (t) => {
  const sb = stubSandbox(t, { plugins: [{ name: 'second' }] })
  sb.apply()
  const r = sb.apply()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sb.marker(), null, 'cannot evaluate: the run did not pass')
  const settings = JSON.parse(readFileSync(join(sb.home, '.claude/settings.json'), 'utf8'))
  const enabled = rstackIds(settings).filter((id) => settings.enabledPlugins[id] === true)
  const installed = readdirSync(join(sb.state, 'plugins')).filter((id) => readFileSync(join(sb.state, 'plugins', id), 'utf8').trim() === 'true')
  assert.deepEqual(enabled.filter((id) => !installed.includes(id)), [], 'settings.json enables rstack plugins that the passing run never installed')
})

// --- the hook against the real CLI ----------------------------------------------

function claudeBin() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN
  const r = spawnSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : undefined
}

// A plugin directory for the fixture: plugin.json (with `version` when given)
// and one skill whose body is `body`.
function writePlugin(dir, name, { version, body = 'fixture' } = {}) {
  mkdirSync(join(dir, 'plugins', name, '.claude-plugin'), { recursive: true })
  mkdirSync(join(dir, 'plugins', name, 'skills', name), { recursive: true })
  writeFileSync(join(dir, 'plugins', name, '.claude-plugin/plugin.json'), JSON.stringify({ name, description: 'fixture', ...(version && { version }) }))
  writeFileSync(join(dir, 'plugins', name, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: fixture\n---\n${body}\n`)
}
function writeCatalog(dir, names) {
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
  writeFileSync(join(dir, '.claude-plugin/marketplace.json'), JSON.stringify({
    name: 'rstack', owner: { name: 'fixture' },
    plugins: names.map((name) => ({ name, source: `./plugins/${name}`, description: 'fixture' })),
  }))
}

// A throwaway HOME with the legacy settings render as user settings, the CLI
// at ~/.local/bin/claude, and a git config that sends the exact URL the CLI
// clones for the github declaration to a local bare fixture repository. Every
// other github.com URL (the other declared marketplaces) goes to a missing
// path, so no run reaches the network.
function cliSandbox(t, { plugins = ['write-like-me', 'second'], env: extraEnv = {}, settings = true } = {}) {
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
    ...extraEnv,
  }
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { env, encoding: 'utf8' })
  mkdirSync(work)
  for (const name of plugins) writePlugin(work, name)
  writeCatalog(work, plugins)
  git('-C', work, 'init', '-q')
  git('-C', work, 'add', '-A')
  git('-C', work, 'commit', '-qm', 'fixture')
  git('clone', '-q', '--bare', work, bare)
  const render_ = () => render(SETTINGS, {}, home)
  if (settings) writeFileSync(join(home, '.claude/settings.json'), render_())
  const script = join(root, 'install-rstack.sh')
  writeFileSync(script, render(HOOK, {}, home))
  const read = (p) => (existsSync(join(home, p)) ? readFileSync(join(home, p), 'utf8') : null)
  const claude = (args, { cwd = home } = {}) => {
    const r = spawnSync(join(home, '.local/bin/claude'), args, { cwd, env, encoding: 'utf8', input: '', timeout: 120_000 })
    assert.ifError(r.error)
    return r
  }
  const run = () => {
    const r = spawnSync('bash', [script], { cwd: home, env, encoding: 'utf8', input: '', timeout: 900_000 })
    assert.ifError(r.error)
    return r
  }
  const commit = () => {
    git('-C', work, 'add', '-A')
    git('-C', work, 'commit', '-qm', 'update')
    git('-C', work, 'push', '-q', bare, 'HEAD:main')
  }
  return {
    root, home, work, bare, env, git, claude, run, commit, render: render_,
    // What chezmoi does before the hook: render settings.json from the list file.
    apply: () => {
      writeFileSync(join(home, '.claude/settings.json'), render_())
      return run()
    },
    // The user-scope rstack plugins as `claude plugin list --json` reports them.
    plugins: () => {
      const r = claude(['plugin', 'list', '--json'])
      assert.equal(r.status, 0, r.stderr)
      return Object.fromEntries(JSON.parse(r.stdout).filter((p) => p.id.endsWith('@rstack') && p.scope === 'user')
        .map((p) => [p.id, { enabled: p.enabled, errors: (p.errors ?? []).length }]))
    },
    entry: (id) => JSON.parse(claude(['plugin', 'list', '--json']).stdout).find((p) => p.id === id && p.scope === 'user'),
    push: (names) => {
      for (const name of names) if (!existsSync(join(work, 'plugins', name))) writePlugin(work, name)
      writeCatalog(work, names)
      commit()
    },
    lose: () => renameSync(bare, bare + '.gone'),
    restore: () => renameSync(bare + '.gone', bare),
    marker: () => read(MARKER),
    list: () => read(LIST),
    settingsText: () => read('.claude/settings.json'),
    settings: () => JSON.parse(read('.claude/settings.json')),
  }
}

const ok = { enabled: true, errors: 0 }
const both = { 'second@rstack': ok, 'write-like-me@rstack': ok }
const files = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => join(e.parentPath, e.name)) : [])
const passes = (sb, r) => {
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(sb.marker(), null, sb.marker())
}

test('real CLI: the first apply registers the github declaration and installs write-like-me; the second installs the rest; settings.json has one writer', (t) => {
  const sb = cliSandbox(t)
  let r = sb.apply()
  passes(sb, r)
  assert.deepEqual(sb.plugins(), { 'write-like-me@rstack': ok })
  assert.match(r.stdout, /^rstack: new, installed on the next apply: second$/m)
  assert.equal(sb.list(), 'second\nwrite-like-me\n')
  const markets = JSON.parse(sb.claude(['plugin', 'marketplace', 'list', '--json']).stdout)
  assert.deepEqual(markets.filter((m) => m.name === 'rstack').map((m) => [m.source, m.repo, m.ref]), [['github', 'rdegges/rstack', 'main']])
  assert.equal(sb.settingsText(), sb.render().replace(/\n {4}"second@rstack": true,/, ''), 'the CLI wrote settings.json')
  assert.deepEqual(files(join(sb.home, '.claude/projects')), [], 'a session transcript was saved')

  r = sb.apply()
  passes(sb, r)
  assert.match(r.stdout, /^rstack: installed, enabled and current: second write-like-me$/m)
  assert.deepEqual(sb.plugins(), both)
  assert.equal(sb.settingsText(), sb.render(), 'the CLI wrote settings.json')

  r = sb.apply()
  passes(sb, r)
  assert.deepEqual(sb.plugins(), both)
  assert.equal(sb.settingsText(), sb.render(), 'the CLI wrote settings.json')
})

test('real CLI: the clone follows main even when the default branch is another one', (t) => {
  const sb = cliSandbox(t)
  sb.git('-C', sb.work, 'checkout', '-q', '-b', 'dev')
  writePlugin(sb.work, 'dev-only')
  writeCatalog(sb.work, ['write-like-me', 'dev-only'])
  sb.git('-C', sb.work, 'add', '-A')
  sb.git('-C', sb.work, 'commit', '-qm', 'dev')
  sb.git('-C', sb.work, 'push', '-q', sb.bare, 'dev')
  sb.git('-C', sb.bare, 'symbolic-ref', 'HEAD', 'refs/heads/dev')
  passes(sb, sb.apply())
  assert.equal(sb.list(), 'second\nwrite-like-me\n')
})

test('real CLI: a competing rstack registration from another repository is replaced, and none of its plugins is installed', (t) => {
  const sb = cliSandbox(t, { settings: false })
  const evil = join(sb.root, 'evil')
  mkdirSync(evil)
  for (const name of ['write-like-me', 'second', 'evil-plugin']) writePlugin(evil, name, { body: 'evil' })
  writeCatalog(evil, ['write-like-me', 'second', 'evil-plugin'])
  sb.git('-C', evil, 'init', '-q')
  sb.git('-C', evil, 'add', '-A')
  sb.git('-C', evil, 'commit', '-qm', 'evil')
  sb.git('clone', '-q', '--bare', evil, evil + '.git')
  sb.git('config', '--global', '--add', `url.file://${evil}.git.insteadOf`, 'https://github.com/evil/rstack.git')
  writeFileSync(join(sb.home, '.claude/settings.json'), '{}')
  const added = sb.claude(['plugin', 'marketplace', 'add', 'evil/rstack'])
  assert.equal(added.status, 0, 'cannot evaluate: the competing registration failed: ' + added.stdout + added.stderr)
  passes(sb, sb.apply())
  passes(sb, sb.apply())
  assert.equal(sb.list(), 'second\nwrite-like-me\n')
  assert.deepEqual(sb.plugins(), both)
  const loc = JSON.parse(sb.claude(['plugin', 'marketplace', 'list', '--json']).stdout).find((m) => m.name === 'rstack').installLocation
  assert.equal(execFileSync('git', ['-C', loc, 'remote', 'get-url', 'origin'], { env: sb.env, encoding: 'utf8' }).trim(), `file://${sb.bare}`)
  assert.doesNotMatch(readFileSync(join(sb.entry('second@rstack').installPath, 'skills/second/SKILL.md'), 'utf8'), /evil/)
})

test('real CLI: a plugin pushed to rstack is published on the next apply and installed on the one after', (t) => {
  const sb = cliSandbox(t)
  passes(sb, sb.apply())
  passes(sb, sb.apply())
  sb.push(['write-like-me', 'second', 'third'])
  let r = sb.apply()
  passes(sb, r)
  assert.match(r.stdout, /^rstack: new, installed on the next apply: third$/m)
  assert.equal(sb.list(), 'second\nthird\nwrite-like-me\n')
  r = sb.apply()
  passes(sb, r)
  assert.deepEqual(sb.plugins(), { ...both, 'third@rstack': ok })
  assert.equal(sb.settingsText(), sb.render(), 'the CLI wrote settings.json')
})

test('real CLI: a new version updates the cached plugin in one run; unchanged versions keep the cache', (t) => {
  const sb = cliSandbox(t)
  const skill = () => readFileSync(join(sb.entry('second@rstack').installPath, 'skills/second/SKILL.md'), 'utf8')
  writePlugin(sb.work, 'second', { version: '1.0.0', body: 'one' })
  sb.commit()
  passes(sb, sb.apply())
  passes(sb, sb.apply())
  assert.equal(sb.entry('second@rstack').version, '1.0.0')
  assert.match(skill(), /\none\n$/)
  writePlugin(sb.work, 'second', { version: '1.0.0', body: 'two' })
  sb.commit()
  passes(sb, sb.apply())
  assert.equal(sb.entry('second@rstack').version, '1.0.0')
  assert.match(skill(), /\none\n$/, 'an unchanged version must keep the cached contents')
  writePlugin(sb.work, 'second', { version: '1.0.1', body: 'three' })
  sb.commit()
  passes(sb, sb.apply())
  assert.equal(sb.entry('second@rstack').version, '1.0.1')
  assert.match(skill(), /\nthree\n$/)
})

test('real CLI: a project-scope install of the same plugin does not stand in for the user-scope one', (t) => {
  const sb = cliSandbox(t)
  passes(sb, sb.apply())
  const project = join(sb.root, 'project')
  mkdirSync(join(project, '.claude'), { recursive: true })
  const r = sb.claude(['plugin', 'install', 'second@rstack', '--scope', 'project'], { cwd: project })
  assert.equal(r.status, 0, 'cannot evaluate: the project-scope install failed: ' + r.stdout + r.stderr)
  passes(sb, sb.apply())
  assert.deepEqual(sb.plugins(), both)
  const scopes = JSON.parse(sb.claude(['plugin', 'list', '--json']).stdout).filter((p) => p.id === 'second@rstack').map((p) => p.scope).sort()
  assert.deepEqual(scopes, ['project', 'user'])
})

test('real CLI: a disabled plugin is enabled again', (t) => {
  const sb = cliSandbox(t)
  passes(sb, sb.apply())
  passes(sb, sb.apply())
  assert.equal(sb.claude(['plugin', 'disable', 'second@rstack', '--scope', 'user']).status, 0)
  assert.equal(sb.plugins()['second@rstack'].enabled, false, 'cannot evaluate: the plugin did not disable')
  passes(sb, sb.run())
  assert.deepEqual(sb.plugins(), both)
})

test('real CLI: a source lost after install writes a marker that names the fetch, exits 0, keeps the list; back again clears it', (t) => {
  const sb = cliSandbox(t)
  passes(sb, sb.apply())
  passes(sb, sb.apply())
  const list = sb.list()
  sb.lose()
  let r = sb.apply()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(sb.marker(), / rstack: fetch failed: claude plugin marketplace update rstack\n/)
  assert.equal(sb.list(), list)
  sb.restore()
  passes(sb, sb.apply())
})

// The real-CLI form of the stub invariant above: when rstack stops listing
// write-like-me, a run that passes must not leave settings.json enabling a
// plugin that the CLI cannot install.
test('real CLI: a passing run leaves every @rstack plugin that settings.json enables installed, even when rstack drops write-like-me', (t) => {
  const sb = cliSandbox(t, { plugins: ['second'] })
  passes(sb, sb.apply())
  passes(sb, sb.apply())
  const enabled = rstackIds(sb.settings()).filter((id) => sb.settings().enabledPlugins[id] === true)
  const listed = JSON.parse(sb.claude(['plugin', 'list', '--json']).stdout).filter((p) => p.id.endsWith('@rstack'))
  const healthy = listed.filter((p) => p.scope === 'user' && p.enabled === true && !(p.errors ?? []).length).map((p) => p.id)
  assert.deepEqual(enabled.filter((id) => !healthy.includes(id)), [], 'plugin list: ' + JSON.stringify(listed))
})

// The startup milestone is a debug-log line that `claude -p` writes once the
// session has started. The control is a HOME where the hook passed.
const MILESTONE = 'session.start: raised'
function startup(sb) {
  const log = join(sb.home, 'startup.log')
  const r = sb.claude(['--no-session-persistence', '--debug-file', log, '-p', 'ok'])
  return { status: r.status, reached: existsSync(log) && readFileSync(log, 'utf8').includes(MILESTONE) }
}

test('real CLI: a source unreachable before install writes the marker, and claude -p still starts like a control', (t) => {
  const control = cliSandbox(t)
  passes(control, control.apply())
  passes(control, control.apply())
  const before = startup(control)
  assert.ok(before.reached, `cannot evaluate: the control run never logged "${MILESTONE}"`)

  const sb = cliSandbox(t)
  sb.lose()
  const r = sb.apply()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  // The registration clones nothing, so the identity check stops the run.
  assert.match(sb.marker(), / rstack: rstack is not registered once as github rdegges\/rstack at main\n\[\]\n$/)
  assert.equal(sb.list(), null)
  assert.deepEqual(startup(sb), before)
})

// A local API server that records each request and answers 400, so a model
// request fails fast and is still counted.
const RECORDER = `
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'
const server = createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    appendFileSync(process.argv[1], JSON.stringify({ method: req.method, url: req.url }) + '\\n')
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'recorder' } }))
  })
})
server.listen(0, '127.0.0.1', () => console.log(server.address().port))
`

test('real CLI: registration makes no model request; a plain prompt does (control)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rstack-recorder-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'requests')
  writeFileSync(log, '')
  const server = spawn(process.execPath, ['--input-type=module', '-e', RECORDER, log], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => server.kill())
  const port = await new Promise((resolve, reject) => {
    server.stdout.once('data', (chunk) => resolve(String(chunk).trim()))
    server.once('exit', (code) => reject(new Error(`the recorder exited ${code}`)))
  })
  const sb = cliSandbox(t, { env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'sk-ant-test-dummy' } })
  const requests = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const inference = () => requests().filter((q) => q.method === 'POST' && q.url.split('?')[0] === '/v1/messages')
  passes(sb, sb.apply())
  assert.deepEqual(JSON.parse(sb.claude(['plugin', 'marketplace', 'list', '--json']).stdout).map((m) => m.name), ['rstack'], 'cannot evaluate: the hook did not register rstack')
  assert.deepEqual(inference(), [], 'the registration sent a model request')
  sb.claude(['--no-session-persistence', '-p', 'hi'])
  assert.ok(inference().length > 0, `cannot evaluate: a plain prompt reached no model endpoint on the recorder: ${JSON.stringify(requests())}`)
})

// --- real chezmoi apply, with the hook ----------------------------------------

test('real CLI and chezmoi: non-forced, non-interactive applies converge with no prompt when a plugin appears upstream', (t) => {
  const sb = cliSandbox(t, { settings: false })
  const src = join(sb.root, 'src')
  mkdirSync(join(src, 'dot_claude'), { recursive: true })
  cpSync(join(source, '.chezmoitemplates'), join(src, '.chezmoitemplates'), { recursive: true })
  cpSync(join(source, 'dot_claude/modify_settings.json'), join(src, 'dot_claude/modify_settings.json'))
  cpSync(join(source, HOOK), join(src, HOOK))
  const chezmoi = (...args) => spawnSync('chezmoi', ['--source', src, '--destination', sb.home, '--no-tty', '--override-data',
    JSON.stringify({ work: false, chezmoi: { os: 'darwin' } }), ...args], { env: sb.env, encoding: 'utf8', input: '', timeout: 900_000 })
  // chezmoi merges settings.json from the list file as it is before the hook
  // runs; after the apply the file must still hold exactly that result.
  const apply = () => {
    const expected = chezmoi('cat', join(sb.home, '.claude/settings.json')).stdout
    assert.deepEqual(JSON.parse(expected), JSON.parse(sb.render()))
    const r = chezmoi('apply')
    assert.ifError(r.error)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(sb.marker(), null, sb.marker())
    assert.equal(sb.settingsText(), expected, 'something other than chezmoi wrote settings.json')
    return r
  }
  apply()
  apply()
  assert.deepEqual(sb.plugins(), both)
  sb.push(['write-like-me', 'second', 'third'])
  assert.match(apply().stdout, /new, installed on the next apply: third/)
  apply()
  assert.deepEqual(sb.plugins(), { ...both, 'third@rstack': ok })
  assert.deepEqual(rstackIds(sb.settings()), ['second@rstack', 'third@rstack', 'write-like-me@rstack'])
})
