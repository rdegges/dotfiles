// Expected paths and hook names were captured from 1575e05 with chezmoi managed
// and cat. Keep the expectations independent of the source being rendered.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE = fileURLToPath(new URL('../../', import.meta.url))
const paths = readFileSync(new URL('managed-paths.txt', import.meta.url), 'utf8')
const commonHooks = [
  'run_before_00-session-policy.sh.tmpl',
  'run_once_after_uninstall-rea.sh.tmpl',
  'run_once_before_preserve-ssh-config.sh',
  'run_once_install-claude-code.sh.tmpl',
  'run_once_install-codex.sh.tmpl',
  'run_once_install-himalaya.sh.tmpl',
  'run_onchange_after_install-cloudflare-cli.sh.tmpl',
  'run_onchange_after_load-launch-agents.sh.tmpl',
  'run_onchange_after_retire-crontab.sh.tmpl',
  'run_onchange_import-vorssaint-settings.sh.tmpl',
  'run_onchange_install-claude-skills.sh.tmpl',
  'run_onchange_install-packages.sh.tmpl',
  'run_onchange_install-tool-versions.sh.tmpl',
  'run_onchange_reconcile-agent-clis.sh.tmpl',
]
const personalHooks = [
  'run_onchange_after_add-workos-mcp.sh.tmpl',
  'run_onchange_after_setup-parallel-mcp.sh.tmpl',
  'run_onchange_after_zz-restart-claude-remote-control.sh.tmpl',
]
const compare = (actual, expected) => assert.deepEqual([...actual].sort(), [...expected].sort())

for (const mode of ['personal', 'work', 'homelab']) {
  test(`legacy ${mode}`, (t) => {
    const work = mode === 'work'
    const homelab = mode === 'homelab'
    const home = mkdtempSync(join(tmpdir(), 'legacy-baseline-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const options = { env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8' }
    const chezmoi = (...args) => execFileSync('chezmoi', [
      '--source', SOURCE, '--destination', home, '--no-tty',
      '--override-data', JSON.stringify({ chezmoi: { os: 'darwin' } }), ...args,
    ], options)

    chezmoi('init', '--promptDefaults', '--promptBool', `Is this a work (Snyk) machine=${work}`,
      '--promptBool', `Is this the homelab server Mac=${homelab}`)
    const config = JSON.parse(execFileSync('python3', ['-c',
      'import json, sys, tomllib; print(json.dumps(tomllib.load(sys.stdin.buffer)))',
    ], { ...options, input: readFileSync(join(home, '.config/chezmoi/chezmoi.toml')) }))
    assert.equal(config.data.work, work)
    assert.equal(config.data.homelab, homelab)
    assert.equal(config.git.autoCommit, true)
    assert.equal(config.git.autoPush, true)

    const managed = chezmoi('managed').trimEnd().split('\n')
    const expected = []
    let modes = []
    for (const line of paths.trimEnd().split('\n')) {
      if (line.startsWith('[')) modes = line.slice(1, -1).split(' ')
      else if (modes.includes(mode)) expected.push(line)
    }
    compare(managed, expected)

    const labels = managed.filter((p) => p.startsWith('Library/LaunchAgents/') && p.endsWith('.plist'))
      .map((p) => execFileSync('python3', ['-c',
        'import plistlib, sys; print(plistlib.loads(sys.stdin.buffer.read())["Label"])',
      ], { ...options, input: chezmoi('cat', join(home, p)) }).trimEnd())
    const jobs = ['chezmoi', 'docker-prune', 'update', 'vault-snapshot']
    if (!work) jobs.push('claude-remote-control')
    if (homelab) jobs.push('app-update', 'tailscale-watchdog')
    compare(labels, jobs.map((job) => `com.rdegges.${job}`))

    const hooks = []
    for (const path of chezmoi('managed', '--include=scripts').trimEnd().split('\n')) {
      const target = join(home, path)
      if (chezmoi('cat', target).length) hooks.push(basename(chezmoi('source-path', target).trimEnd()))
    }
    const expectedHooks = [...commonHooks]
    if (!work) expectedHooks.push(...personalHooks)
    if (!homelab) expectedHooks.push('run_after_install-rstack.sh.tmpl')
    if (homelab) expectedHooks.push('run_onchange_after_configure-homelab-updaters.sh.tmpl')
    compare(hooks, expectedHooks)

    if (work) {
      // Seed a personal-only action in the observed work hooks.
      assert.throws(() => compare([...hooks, personalHooks[0]], expectedHooks), assert.AssertionError)
    }
  })
}
