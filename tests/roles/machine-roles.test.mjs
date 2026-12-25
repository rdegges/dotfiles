import { testShells } from './shells.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { render, source } from './render.mjs'

const jobs = {
  services: ['chezmoi', 'tailscale-watchdog', 'update', 'vault-snapshot'],
  agent: ['chezmoi', 'claude-remote-control', 'docker-prune', 'herdr-server', 'update'],
}
const common = ['00-session-policy', 'preserve-ssh-config', 'install-packages', 'load-launch-agents']
const hooks = {
  services: [...common, 'configure-homelab-updaters'],
  other: ['install-claude-code', 'install-codex', 'install-tool-versions', 'import-vorssaint-settings',
    'install-cloudflare-cli', 'reconcile-agent-clis', 'zz-restart-claude-remote-control'],
}
const legacyOnly = ['install-claude-skills', 'add-workos-mcp', 'setup-parallel-mcp', 'install-himalaya', 'retire-crontab', 'install-rstack']
test('every cron and launchd source has a role classification', () => {
  const plistNames = readdirSync(join(source, 'private_Library/LaunchAgents')).map(f => f.replace(/^com\.rdegges\.|\.plist\.tmpl$/g, ''))
  compare(plistNames, new Set([...jobs.agent, ...jobs.services, 'app-update']))
  compare(readdirSync(join(source, 'dot_cron')), ['lib', ...['app-update', 'cf-update', 'chezmoi-update', 'tailscale-watchdog',
    'herdr-server', 'tool-versions-bump', 'update', 'vault-snapshot', 'wait-for-network'].map(name => 'executable_' + name + '.sh'),
    'executable_claude-remote-control.sh.tmpl'])
})

const compare = (actual, expected) => assert.deepEqual([...actual].sort(), [...expected].sort())

// A change here would make the hourly job try to reload itself on a live Mac.
for (const role of ['legacy', 'services']) {
  test(role + ' hourly plist matches the bytes loaded at 984f8c7', () => {
    const plist = render('private_Library/LaunchAgents/com.rdegges.chezmoi.plist.tmpl',
      { role, chezmoi: { os: 'darwin', homeDir: '/Users/mini' } })
    assert.deepEqual(Buffer.from(plist), readFileSync(join(source, 'tests/roles/chezmoi-' + role + '.plist')))
  })
}

test('the services hook check rejects a source that enables the Claude installer', t => {
  const home = mkdtempSync(join(tmpdir(), 'seeded-role-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const fixture = join(home, 'src')
  cpSync(join(source, '.chezmoitemplates'), join(fixture, '.chezmoitemplates'), { recursive: true })
  const file = 'run_once_install-claude-code.sh.tmpl'
  const original = readFileSync(join(source, file), 'utf8')
  const check = () => {
    const actual = execFileSync('chezmoi', ['-S', fixture, '-D', home, '--override-data',
      JSON.stringify({ role: 'services', chezmoi: { os: 'darwin' } }), 'cat', join(home, 'install-claude-code.sh')],
    { env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8' })
    assert.equal(actual, '', 'services activated the Claude installer')
  }
  writeFileSync(join(fixture, file), original)
  check()
  writeFileSync(join(fixture, file), original.replace('list "legacy" "agent"', 'list "legacy" "agent" "services"'))
  assert.throws(check, /services activated the Claude installer/)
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

for (const role of ['services']) {
  test(role + ' installs only its classified jobs, hooks and profiles on both applies', t => {
    const home = mkdtempSync(join(tmpdir(), 'mini-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const env = { PATH: process.env.PATH, HOME: home }
    const data = { chezmoi: { os: 'darwin' } }
    const cm = (...args) => execFileSync('chezmoi', ['-S', source, '-D', home, '--no-tty', '--override-data', JSON.stringify(data), ...args], { env, encoding: 'utf8' })
    // init uses the kernel OS while execute-template --init accepts the Darwin override.
    const config = cm('execute-template', '--init', '--promptChoice', 'role=' + role, '--file', join(source, '.chezmoi.toml.tmpl'))
    assert.match(config, /autoCommit = false\s+autoPush = false/)
    assert.match(config, /work = false\s+homelab = false/)
    assert.ok(config.includes('role = "' + role + '"'))
    mkdirSync(join(home, '.config/chezmoi'), { recursive: true })
    writeFileSync(join(home, '.config/chezmoi/chezmoi.toml'), config)
    const read = file => readFileSync(join(home, file), 'utf8')
    const managed = cm('managed', '--include=scripts').trim().split('\n')
    compare(managed.map(f => f.slice(0, -3)), new Set([...hooks.services, ...hooks.other, ...legacyOnly]))
    compare(managed.filter(f => cm('cat', join(home, f)).length).map(f => f.slice(0, -3)), hooks[role])
    const loader = cm('cat', join(home, 'load-launch-agents.sh'))
    compare([...loader.match(/^labels=\(([\s\S]*?)\)/m)[1].matchAll(/'com\.rdegges\.([^']+)'/g)].map(m => m[1]), jobs[role])
    for (let pass = 0; pass < 2; pass++) {
      cm('apply', '--force', '--exclude=scripts,externals')
      const plists = readdirSync(join(home, 'Library/LaunchAgents')).map(f => {
        const parsed = JSON.parse(execFileSync('python3', ['-c', 'import json,plistlib,sys; print(json.dumps(plistlib.loads(sys.stdin.buffer.read())))'], { input: read('Library/LaunchAgents/' + f) }))
        const job = parsed.Label.replace('com.rdegges.', '')
        const cmd = parsed.ProgramArguments.at(-1)
        if (job === 'update') assert.ok(cmd.includes('update.sh ' + role + ';'))
        if (job === 'vault-snapshot') assert.ok(cmd.includes('--strict "$HOME/Vault/Personal"'))
        if (job === 'chezmoi') assert.ok(cmd.includes('chezmoi-update.sh ' + role + ';'))
        if (job === 'tailscale-watchdog') assert.ok(cmd.includes('--markers-only'))
        return job
      })
      compare(plists, jobs[role])
      compare(readdirSync(join(home, '.brew')), ['Brewfile.' + role])
      compare(readdirSync(join(home, '.cron')), ['vault-snapshot.sh', 'tailscale-watchdog.sh', 'chezmoi-update.sh', 'lib', 'update.sh', 'wait-for-network.sh'])
      for (const path of ['.config/aws', '.config/himalaya', '.agents/skills/work-tracking']) assert.equal(existsSync(join(home, path)), false)
      for (const path of ['.claude', '.codex', '.agents', '.config/herdr', '.config/opencode', '.config/vorssaint', '.tool-versions'])
        assert.equal(existsSync(join(home, path)), false, path)
      assert.doesNotMatch(read('.gitconfig'), /gh auth git-credential/)
      assert.doesNotMatch(read('.oh-my-zsh/custom/aliases.zsh'), /^alias (ca|ce|ci|cu|bd)=/m)
    }
    mkdirSync(join(home, '.config/parallel'), { recursive: true })
    writeFileSync(join(home, '.config/parallel/api-key'), 'read-sentinel')
    const shell = execFileSync('zsh', ['-c', 'env'], { env, encoding: 'utf8' })
    assert.match(shell, /PATH=.*\.local\/bin/)
    assert.doesNotMatch(shell, /read-sentinel|OP_BIOMETRIC_UNLOCK_ENABLED/)
    assert.equal(shell.includes('CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1'), false)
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
  for (const role of ['agent', 'services', 'agnt']) assert.equal(render('.chezmoiremove', { role }).trim(), '', role)
})

for (const [data, key] of [[{ role: 'agnt' }, 'role'], [{ role: true }, 'role'], [{ role: '' }, 'role'],
  [{ role: 'services', work: true }, 'work'], [{ role: 'services', homelab: true }, 'homelab']]) {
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

// Legacy Macs that never re-ran init have no role key. Their installers must keep
// warning and continuing; only the agent turns every failure into a failed apply.
for (const data of [{}, { role: 'legacy' }]) {
  test('legacy installers keep warn-and-continue ' + JSON.stringify(data), () => {
    const skills = render('run_onchange_install-claude-skills.sh.tmpl', data)
    assert.match(skills, /npx skills add "\$source" -g -y 2>&1 \|\| echo "Warning: failed to install \$source"/)
    assert.equal(skills.match(/^ *exit 0$/gm)?.length, 2)
    assert.doesNotMatch(skills, /exit 1/)
    const tools = render('run_onchange_install-tool-versions.sh.tmpl', data)
    assert.match(tools, /asdf install "\$tool" "\$version" \|\| echo "Warning/)
    assert.doesNotMatch(tools, /exit 1|npx skills/)
  })
}
test('agent tool-version installer fails on every missing prerequisite and installs skills strictly', () => {
  const tools = render('run_onchange_install-tool-versions.sh.tmpl', { role: 'agent' })
  assert.match(tools, /asdf install "\$tool" "\$version" \|\| exit 1/)
  assert.doesNotMatch(tools, /Warning|exit 0/)
  assert.match(tools, /npx skills add "\$source" -g -y 2>&1 \|\| exit 1\n/)
  assert.equal(render('run_onchange_install-claude-skills.sh.tmpl', { role: 'agent' }), '')
})

// Run the rendered agent installer: a failing skill install must fail the apply.
testShells('agent skill installer exits non-zero when one skill fails', (t, bash) => {
  const home = mkdtempSync(join(tmpdir(), 'agent-skills-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  mkdirSync(join(home, '.agents'))
  writeFileSync(join(home, '.agents/skills.txt'), 'good/skill\nbad/skill\n')
  writeFileSync(join(home, '.tool-versions'), '')
  writeFileSync(join(bin, 'asdf'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFileSync(join(bin, 'npx'), '#!/bin/sh\necho "$*" >> "$HOME/npx"\ncase "$3" in bad/*) exit 7;; esac\n', { mode: 0o755 })
  const script = render('run_onchange_install-tool-versions.sh.tmpl', { role: 'agent' })
  const r = spawnSync(bash, [], { input: script, encoding: 'utf8', env: { HOME: home, PATH: bin + ':/usr/bin:/bin' } })
  assert.notEqual(r.status, 0, r.stdout)
  assert.doesNotMatch(r.stdout, /installation complete/)
  assert.equal(readFileSync(join(home, 'npx'), 'utf8'), 'skills add good/skill -g -y\nskills add bad/skill -g -y\n')
})

for (const [role, cli] of [['agent', 'claude-code'], ['agent', 'codex'], ['legacy', 'himalaya']]) {
  testShells(cli + ' installer propagates a failed download through the pipeline', (t, bash) => {
    const home = mkdtempSync(join(tmpdir(), 'installer-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    writeFileSync(join(home, 'curl'), '#!/bin/sh\ntouch "$HOME/download"\nexit 23\n', { mode: 0o755 })
    const input = render('run_once_install-' + cli + '.sh.tmpl', { role }, home)
    const r = spawnSync(bash, [], { input, env: { HOME: home, PATH: home + ':/bin:/usr/bin' } })
    assert.equal(r.status, 23, String(r.stderr))
    assert.ok(existsSync(join(home, 'download')))
  })
}

testShells('agent Cloudflare install passes the shim path and returns the updater status', (t, bash) => {
  const home = mkdtempSync(join(tmpdir(), 'cf-installer-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, '.cron'))
  writeFileSync(join(home, '.cron/cf-update.sh'), '#!/bin/sh\nprintf "%s\\n" "$PATH" "$WAIT_FOR_NETWORK"\nexit 19\n', { mode: 0o755 })
  const input = render('run_onchange_after_install-cloudflare-cli.sh.tmpl', { role: 'agent' }, home)
  const r = spawnSync(bash, [], { input, encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin' } })
  assert.equal(r.status, 19, r.stderr)
  assert.equal(r.stdout, home + '/.asdf/shims:/usr/bin:/bin\ntrue\n')
})

// Tester addition: the role render above covers services and agent only. The
// Herdr wrapper and its login plist must also stay off every legacy Mac.
for (const data of [{}, { role: 'legacy' }, { role: 'legacy', work: true }, { role: 'legacy', homelab: true }, { role: 'services' }, { role: 'agent' }]) {
  test('only the agent role manages the Herdr login files ' + JSON.stringify(data), () => {
    const ignored = render('.chezmoiignore', data).split('\n').map(line => line.trim())
    for (const file of ['.cron/herdr-server.sh', 'Library/LaunchAgents/com.rdegges.herdr-server.plist'])
      assert.equal(ignored.includes(file), data.role !== 'agent', file)
  })
}
