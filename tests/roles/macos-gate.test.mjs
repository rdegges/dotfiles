import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fidelity, macosCases } from '../docker-report.mjs'

// The macOS gate has two halves: Docker skips exactly the cases named in
// tests/macos-cases.json, and the macOS workflow runs those cases with
// CRC_MACOS_SH=/bin/bash. A pass here proves the parts of that contract that
// can be checked anywhere: a non-Apple CRC_MACOS_SH fails instead of
// skipping, the workflow selects every listed file and name, and the workflow
// keeps its read-only, pinned shape. It does not prove macOS behaviour; only
// the workflow run does.

const root = new URL('../../', import.meta.url).pathname
const shells = new URL('./shells.mjs', import.meta.url).href
const reporter = new URL('../docker-report.mjs', import.meta.url).pathname

// Run one testShells case in a child runner and return docker-report's JSON.
function runTarget(t, env) {
  const dir = mkdtempSync(join(tmpdir(), 'macos-gate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'target.test.mjs')
  writeFileSync(file, `import { testShells } from ${JSON.stringify(shells)}\ntestShells('probe', () => {})\n`)
  const childEnv = { ...process.env, ...env }
  // A child of the runner would otherwise report to this runner, not to stdout.
  delete childEnv.NODE_TEST_CONTEXT
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete childEnv[key]
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=' + reporter, file], { cwd: dir, env: childEnv, encoding: 'utf8' })
  return { status: r.status, report: JSON.parse(r.stdout) }
}

function fakeShell(t, machtype) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-shell-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const shell = join(dir, 'bash')
  writeFileSync(shell, `#!/bin/sh\necho '${machtype}'\n`, { mode: 0o755 })
  return shell
}

test('an unset CRC_MACOS_SH skips only the macOS variant, under the reason the Docker report accepts', t => {
  const { status, report } = runTarget(t, { CRC_MACOS_SH: undefined })
  assert.equal(status, 0)
  assert.deepEqual(report.skipped.map(({ name, reason }) => [name, reason]), [['macos bash: probe', 'CRC_MACOS_SH is unset']])
  assert.deepEqual(report.passed.map(({ name }) => name), ['linux bash: probe'])
})

const nonApple = {
  'a shell that reports a Linux MACHTYPE': t => fakeShell(t, 'x86_64-pc-linux-gnu'),
  'a shell that reports an Apple MACHTYPE from a path other than /bin/bash': t => fakeShell(t, 'arm64-apple-darwin26'),
  'an empty value': () => '',
}
if (process.platform !== 'darwin') nonApple['the host bash on Linux'] = () => execFileSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim()

for (const [label, shell] of Object.entries(nonApple)) {
  test('CRC_MACOS_SH set to ' + label + ' fails the macOS variant instead of skipping it', t => {
    const { status, report } = runTarget(t, { CRC_MACOS_SH: shell(t) })
    assert.notEqual(status, 0)
    assert.deepEqual(report.skipped, [])
    assert.equal(report.counts.failed, 1)
    assert.deepEqual(report.passed.map(({ name }) => name), ['linux bash: probe'])
  })
}

test('the workflow file selector lists the fidelity test and every file with a named macOS case', () => {
  const selected = execFileSync('/bin/bash', ['tests/macos-test-files.sh'], { cwd: root, encoding: 'utf8' }).trim().split('\n')
  assert.ok(selected.includes(fidelity))
  for (const file of Object.keys(macosCases)) assert.ok(selected.includes(file), 'not selected: ' + file)
  assert.equal(new Set(selected).size, selected.length)
})

test('the workflow name pattern matches every named macOS case outside the fully run files', () => {
  const runner = readFileSync(join(root, 'tests/run-on-macos.mjs'), 'utf8')
  const [, source] = runner.match(/'--test-name-pattern=(.+?)'\]/)
  const pattern = new RegExp(source.replaceAll('\\\\', '\\'))
  for (const [file, names] of Object.entries(macosCases)) {
    if (file === fidelity || readFileSync(join(root, file), 'utf8').includes('CRC_MACOS_SH')) continue
    for (const name of names) assert.match(name, pattern, file)
  }
})

test('the macOS workflow keeps a read-only token, pinned actions, hosted macOS and no privileged trigger', () => {
  const workflow = readFileSync(join(root, '.github/workflows/macos-target-shell.yml'), 'utf8')
  assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m)
  assert.equal(workflow.match(/^\s*permissions:/gm).length, 1)
  assert.doesNotMatch(workflow, /pull_request_target|workflow_run|self-hosted|secrets\./)
  assert.match(workflow, /^ {4}runs-on: (macos|xcode)-[\w.-]+$/m)
  assert.match(workflow, /^ {6}CRC_MACOS_SH: \/bin\/bash$/m)
  const uses = [...workflow.matchAll(/uses: (\S+)/g)].map(m => m[1])
  assert.ok(uses.length > 0)
  for (const ref of uses) assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, ref)
  assert.match(workflow, /persist-credentials: false/)
  assert.match(workflow, /node tests\/run-on-macos\.mjs /)
})
