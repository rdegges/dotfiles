// dot_claude/modify_settings.json and dot_codex/modify_config.toml merge the
// managed settings into the file each tool writes itself.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { render, source } from '../roles/render.mjs'

const CLAUDE = '.claude/settings.json'
const CODEX = '.codex/config.toml'
const MANAGED = { [CLAUDE]: '.chezmoitemplates/claude-settings.json', [CODEX]: '.chezmoitemplates/codex-config.toml' }

// Applies `file` over `before` (undefined: no file) and returns the result.
function apply(t, file, before, role = 'legacy') {
  const home = mkdtempSync(join(tmpdir(), 'merge-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const target = join(home, file)
  mkdirSync(join(target, '..'), { recursive: true })
  if (before !== undefined) writeFileSync(target, typeof before === 'function' ? before(render(MANAGED[file], { role }, home)) : before)
  const run = () => spawnSync('chezmoi', ['--source', source, '--destination', home, '--no-tty', '--override-data',
    JSON.stringify({ work: false, role, chezmoi: { os: 'darwin' } }), 'apply', '--force', target],
  { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } })
  const read = () => (existsSync(target) ? readFileSync(target, 'utf8') : undefined)
  const { status, stderr } = run()
  const managed = render(MANAGED[file], { role }, home)
  return { status, stderr, managed, text: read(), again: () => { assert.equal(run().status, 0); return read() } }
}
const toml = (text) => {
  const r = spawnSync('python3', ['-c', 'import json,sys,tomllib; print(json.dumps(tomllib.loads(sys.stdin.read())))'], { input: text, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}

for (const file of [CLAUDE, CODEX]) {
  for (const [name, before] of [['missing', undefined], ['empty', ''], ['blank', ' \n']]) {
    test(`${file}: a ${name} file becomes the managed text`, (t) => {
      const r = apply(t, file, before)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.text, r.managed)
    })
  }
  test(`${file}: a file that does not parse fails the apply and stays as it is`, (t) => {
    const r = apply(t, file, '{"a": =')
    assert.notEqual(r.status, 0)
    assert.equal(r.text, '{"a": =')
  })
}

test('Claude keeps its model, its effort and unknown keys; managed values win, false and empty ones too', (t) => {
  const managed = JSON.parse(render(MANAGED[CLAUDE]))
  assert.ok(!('model' in managed) && !('effortLevel' in managed))
  assert.equal(managed.enabledPlugins['parallel@synced'], false)
  assert.equal(managed.attribution.commit, '')
  for (const local of [{ model: 'opus', effortLevel: 'high' }, { model: 'sonnet' }, { effortLevel: 'low' }, { mine: { a: [1] } }, {}]) {
    const r = apply(t, CLAUDE, JSON.stringify({
      ...local, remoteControlAtStartup: false, attribution: { commit: 'x' }, enabledPlugins: { 'parallel@synced': true },
      permissions: { allow: ['Bash(old)'] },
    }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.text), { ...JSON.parse(r.managed), ...local })
    assert.equal(r.again(), r.text)
  }
})

test('a settings.json that already has every managed value keeps its bytes', (t) => {
  let text
  const r = apply(t, CLAUDE, (managed) => (text = JSON.stringify({ zz: 1, ...JSON.parse(managed) })))
  assert.equal(r.text, text)
})

test('rstack plugins from Ansible stay on an agent box; elsewhere the dotfiles list is complete', (t) => {
  const before = JSON.stringify({ enabledPlugins: { 'gone@rstack': true, 'mine@other': true } })
  const agent = JSON.parse(apply(t, CLAUDE, before, 'agent').text).enabledPlugins
  assert.equal(agent['gone@rstack'], true)
  assert.equal(agent['mine@other'], true)
  const legacy = JSON.parse(apply(t, CLAUDE, before).text).enabledPlugins
  assert.ok(!('gone@rstack' in legacy))
  assert.equal(legacy['mine@other'], true)
  assert.equal(legacy['write-like-me@rstack'], true)
})

test('Codex keeps its model, its effort and what the apps write, on every role', (t) => {
  const before = 'model = "local"\nmodel_reasoning_effort = "high"\nnotify = ["a", "b"]\n[history]\npersistence = "none"\n[projects."/a b"]\ntrust_level = "trusted"\n[plugins."x@y"]\nenabled = true\n'
  for (const role of ['legacy', 'agent']) {
    const managed = toml(render(MANAGED[CODEX], { role }))
    assert.ok(!('model' in managed) && !('model_reasoning_effort' in managed))
    const r = apply(t, CODEX, before, role)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(toml(r.text), {
      ...managed,
      model: 'local',
      model_reasoning_effort: 'high',
      notify: ['a', 'b'],
      projects: { '/a b': { trust_level: 'trusted' } },
      plugins: { 'x@y': { enabled: true } },
    })
    assert.equal(r.again(), r.text)
  }
})
