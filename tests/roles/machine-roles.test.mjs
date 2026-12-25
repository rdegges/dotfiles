import { testShells } from './shells.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { render, source } from './render.mjs'

test('the cron and launchd sources are the known ones', () => {
  const plistNames = readdirSync(join(source, 'private_Library/LaunchAgents')).map(f => f.replace(/^com\.rdegges\.|\.plist\.tmpl$/g, ''))
  compare(plistNames, ['app-update', 'chezmoi', 'claude-remote-control', 'docker-prune',
    'tailscale-watchdog', 'update', 'vault-snapshot'])
  compare(readdirSync(join(source, 'dot_cron')), ['lib', ...['app-update', 'cf-update', 'chezmoi-update', 'tailscale-watchdog',
    'tool-versions-bump', 'update', 'vault-snapshot', 'wait-for-network'].map(name => 'executable_' + name + '.sh'),
    'executable_claude-remote-control.sh.tmpl'])
})

const compare = (actual, expected) => assert.deepEqual([...actual].sort(), [...expected].sort())

// A change here would make the hourly job try to reload itself on a live Mac.
test('the hourly plist matches the bytes loaded at 984f8c7', () => {
  const plist = render('private_Library/LaunchAgents/com.rdegges.chezmoi.plist.tmpl', { chezmoi: { os: 'darwin', homeDir: '/Users/mini' } })
  assert.deepEqual(Buffer.from(plist), readFileSync(join(source, 'tests/roles/chezmoi-legacy.plist')))
})

for (const work of [false, true]) for (const homelab of [false, true]) {
  test(`re-init preserves legacy work=${work}, homelab=${homelab} without an existing role`, t => {
    const home = mkdtempSync(join(tmpdir(), 'upgrade-role-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const fixture = join(home, 'src')
    cpSync(join(source, '.chezmoitemplates'), join(fixture, '.chezmoitemplates'), { recursive: true })
    // Real init uses the kernel OS even with --override-data. Select only its
    // Darwin config branch in this fixture; the matrix uses the unedited source.
    const template = readFileSync(join(source, '.chezmoi.toml.tmpl'), 'utf8')
    writeFileSync(join(fixture, '.chezmoi.toml.tmpl'), template.replaceAll('eq .chezmoi.os "darwin"', 'eq .chezmoi.os "linux"'))
    const config = join(home, '.config/chezmoi/chezmoi.toml')
    mkdirSync(join(home, '.config/chezmoi'), { recursive: true })
    writeFileSync(config, `[data]\nwork = ${work}\nhomelab = ${homelab}\n`)
    execFileSync('chezmoi', ['-S', fixture, '-D', home, '--no-tty', 'init', '--promptDefaults'], { env: { PATH: process.env.PATH, HOME: home } })
    const parsed = JSON.parse(execFileSync('python3', ['-c', 'import tomllib,json,sys; print(json.dumps(tomllib.load(open(sys.argv[1],"rb"))))', config]))
    assert.deepEqual(parsed.data, { role: 'legacy', work, homelab })
    assert.deepEqual(parsed.git, { autoCommit: true, autoPush: true })
  })
}

// Agent boxes: homelab's Ansible owns the tools, the jobs and ~/.ssh/config.
const agentFiles = ['.agents/AGENTS.md', '.agents/skills/session-trace', '.agents/skills/simple-english', '.claude/CLAUDE.md',
  '.claude/settings.json', '.codex/AGENTS.md', '.codex/config.toml', '.config/opencode/AGENTS.md', '.gitconfig', '.gitignore']
const macFiles = ['.claude/vault-agent-settings.json', '.oh-my-zsh/custom/aliases.zsh', '.zprofile', '.zshenv', '.zshrc']
const workFiles = ['.agents/skills/work-tracking', '.claude/skills/ai-eng-membership/SKILL.md', '.claude/skills/work-tracking/SKILL.md']
const keep = { 'AGENTS.md': 'mine', '.codex/agents/mine.toml': 'mine', '.ssh/config': 'Host nas\n', '.claude/skills/audit-media/SKILL.md': 'mine' }

for (const { os, work } of [{ os: 'darwin', work: false }, { os: 'darwin', work: true }, { os: 'linux', work: false }]) {
  test(`agent on ${os}, work=${work}: writes only config files, runs nothing and removes nothing`, t => {
    const home = mkdtempSync(join(tmpdir(), 'agent-box-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    for (const [file, text] of Object.entries(keep)) {
      mkdirSync(join(home, file, '..'), { recursive: true })
      writeFileSync(join(home, file), text)
    }
    const env = { PATH: process.env.PATH, HOME: home }
    const cm = (...args) => execFileSync('chezmoi', ['-S', source, '-D', home, '--no-tty', '--override-data',
      JSON.stringify({ role: 'agent', work, homelab: false, chezmoi: { os, arch: 'arm64' } }), ...args], { env, encoding: 'utf8' })
    assert.equal(cm('managed', '--include=scripts').trim(), '')
    const shared = /^\.claude\/(agents|evals|workflows|skills\/(graph-engineering|request-intake|session-trace|simple-english|update-homelab))\//
    compare(cm('managed', '--include=files,symlinks').trim().split('\n').filter(f => !shared.test(f)),
      [...agentFiles, ...(os === 'darwin' ? macFiles : []), ...(work ? workFiles : [])])
    for (let pass = 0; pass < 2; pass++) {
      cm('apply', '--force')
      for (const [file, text] of Object.entries(keep)) assert.equal(readFileSync(join(home, file), 'utf8'), text, file)
      for (const dir of readdirSync(join(home, '.agents/skills'))) {
        const link = join(home, '.agents/skills', dir)
        assert.ok(lstatSync(link).isSymbolicLink() && existsSync(link), link)
      }
      assert.equal(cm('diff'), '')
    }
    const git = key => spawnSync('git', ['config', '--file', join(home, '.gitconfig'), '--get-all', key], { encoding: 'utf8' }).stdout
    const gh = os === 'darwin' ? '/opt/homebrew/bin/gh' : '/usr/bin/gh'
    for (const host of ['github.com', 'gist.github.com']) assert.equal(git(`credential.https://${host}.helper`), `\n!${gh} auth git-credential\n`)
    assert.equal(git('core.editor'), '')
    const settings = JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'))
    assert.ok(settings.permissions.allow.includes(`Edit(//${os === 'darwin' ? 'Users' : 'home'}/rdegges/Vault/Personal/**)`))
    assert.equal(settings.permissions.defaultMode, 'bypassPermissions')
    assert.equal(settings.enabledPlugins['pkms@rdegges'], true)
    const codex = readFileSync(join(home, '.codex/config.toml'), 'utf8')
    assert.match(codex, /^sandbox_mode = "danger-full-access"$/m)
    assert.doesNotMatch(codex, /mcp_servers.parallel/)
    if (os !== 'darwin') return
    // No Oh My Zsh, Starship or Neovim: the shell starts clean and has the aliases.
    const shell = spawnSync('zsh', ['-i', '-c', 'alias cc; env'], { encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin', TERM: 'dumb' } })
    assert.equal(shell.stderr, '')
    assert.match(shell.stdout, /^cc=.*--dangerously-skip-permissions/)
    assert.match(shell.stdout, /CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1/)
    assert.doesNotMatch(shell.stdout, /OP_BIOMETRIC_UNLOCK_ENABLED/)
  })
}

// Ansible writes this data; a later `chezmoi init` by hand must not change it.
for (const os of ['darwin', 'linux']) for (const work of [true, false]) {
  test(`init on an agent box keeps its data: ${os}, work=${work}`, t => {
    const home = mkdtempSync(join(tmpdir(), 'agent-init-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const text = execFileSync('chezmoi', ['-S', source, '-D', home, '--no-tty', '--override-data',
      JSON.stringify({ role: 'agent', work, homelab: false, chezmoi: { os } }),
      'execute-template', '--init', '--file', join(source, '.chezmoi.toml.tmpl')], { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } })
    assert.match(text, /^  autoCommit = false\n  autoPush = false$/m)
    assert.match(text, new RegExp(`^\\[data\\]\\n  work = ${work}\\n  homelab = false\\n  role = "agent"$`, 'm'))
  })
}

test('only the everyday Macs have files that chezmoi deletes', () => {
  assert.match(render('.chezmoiremove', { role: 'legacy' }), /^\.codex\/agents\/\*\.toml$/m)
  for (const role of ['agent', 'agnt']) assert.equal(render('.chezmoiremove', { role }).trim(), '', role)
})

for (const [data, key] of [[{ role: 'agnt' }, 'role'], [{ role: true }, 'role'], [{ role: '' }, 'role'],
  [{ role: 'agent', work: 'yes' }, 'work'], [{ role: 'agent', homelab: true }, 'homelab']]) {
  test('invalid stored config ' + JSON.stringify(data) + ' protects the login and rejects init', t => {
    const home = mkdtempSync(join(tmpdir(), 'invalid-role-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const r = spawnSync('chezmoi', ['-S', source, '--override-data', JSON.stringify({ ...data, chezmoi: { os: 'darwin' } }),
      'execute-template', '--init', '--file', join(source, '.chezmoi.toml.tmpl')], { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } })
    assert.notEqual(r.status, 0)
    assert.ok(r.stderr.includes('invalid data.' + key), r.stderr)
    assert.ok(render('run_before_00-session-policy.sh.tmpl', data).includes('LOCK_PLIST'))
    for (const hook of ['run_onchange_after_setup-parallel-mcp.sh.tmpl', 'run_once_install-claude-code.sh.tmpl',
      'run_onchange_after_zz-restart-claude-remote-control.sh.tmpl']) assert.equal(render(hook, data), '')
  })
}

test('off macOS a retired or unknown role stops the apply before it writes a file', t => {
  for (const role of ['services', 'agnt']) {
    const home = mkdtempSync(join(tmpdir(), 'linux-role-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const r = spawnSync('chezmoi', ['-S', source, '-D', home, '--no-tty', '--override-data', JSON.stringify({ role, work: false, chezmoi: { os: 'linux' } }),
      'apply', '--force', '--exclude=scripts,externals'], { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /invalid data\.role/)
    for (const file of ['.gitconfig', '.ssh', '.claude', '.zshenv']) assert.equal(existsSync(join(home, file)), false, file)
  }
})

for (const cli of ['claude-code', 'codex', 'himalaya']) {
  testShells(cli + ' installer propagates a failed download through the pipeline', (t, bash) => {
    const home = mkdtempSync(join(tmpdir(), 'installer-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    writeFileSync(join(home, 'curl'), '#!/bin/sh\ntouch "$HOME/download"\nexit 23\n', { mode: 0o755 })
    const input = render('run_once_install-' + cli + '.sh.tmpl', {}, home)
    const r = spawnSync(bash, [], { input, env: { HOME: home, PATH: home + ':/bin:/usr/bin' } })
    assert.equal(r.status, 23, String(r.stderr))
    assert.ok(existsSync(join(home, 'download')))
  })
}

testShells('the Cloudflare install skips the network wait and returns the updater status', (t, bash) => {
  const home = mkdtempSync(join(tmpdir(), 'cf-installer-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, '.cron'))
  writeFileSync(join(home, '.cron/cf-update.sh'), '#!/bin/sh\nprintf "%s\\n" "$PATH" "$WAIT_FOR_NETWORK"\nexit 19\n', { mode: 0o755 })
  const input = render('run_onchange_after_install-cloudflare-cli.sh.tmpl', {}, home)
  const r = spawnSync(bash, [], { input, encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin' } })
  assert.equal(r.status, 19, r.stderr)
  assert.equal(r.stdout, '/usr/bin:/bin\ntrue\n')
})
