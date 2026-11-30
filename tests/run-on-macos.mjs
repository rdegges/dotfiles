import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { fidelity, macosCases } from './docker-report.mjs'

const files = readFileSync(process.argv[2], 'utf8').trim().split('\n').filter(Boolean)
const passed = []
const counts = { passed: 0, failed: 0, skipped: 0, cancelled: 0, todo: 0 }

function run(selected, options = [], shell = '/bin/bash') {
  if (!selected.length) return
  console.log('node --test', ...options, ...selected)
  const result = spawnSync(process.execPath, [
    '--test', '--test-concurrency=2', '--test-reporter=./tests/docker-report.mjs', ...options, ...selected,
  ], { env: { ...process.env, CRC_MACOS_SH: shell }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  assert.ifError(result.error)
  const report = JSON.parse(result.stdout)
  for (const key of Object.keys(counts)) counts[key] += report.counts[key]
  passed.push(...report.passed)
  for (const skip of report.skipped) console.error('SKIP', skip)
  assert.equal(report.counts.skipped, 0, 'macOS must run every selected case')
  assert.equal(result.status, 0, result.signal || 'node --test failed')
  assert.equal(report.counts.passed, report.counts.tests, 'every selected case must pass')
  assert.deepEqual(report.files.sort(), [...selected].sort(), 'each selected file must run a registered case')
}

try {
  assert.equal(process.platform, 'darwin')
  assert.equal(process.env.CRC_MACOS_SH, '/bin/bash')
  assert.ok(files.includes(fidelity), 'missing fidelity test')
  // Run direct users in full. Mixed Linux/macOS files register their target
  // cases through shells.mjs. Docker runs the Linux cases in those files.
  const full = files.filter(file => file === fidelity || readFileSync(file, 'utf8').includes('CRC_MACOS_SH'))
  run(full)
  run(files.filter(file => !full.includes(file)), ['--test-name-pattern=^(macos |(?:wrapper|filter) \\(macos-sh)'])
  for (const [file, names] of Object.entries(macosCases)) {
    const ran = passed.filter(test => test.file === file).map(test => test.name)
    for (const name of names) assert.ok(ran.includes(name), `missing macOS case: ${file} — ${name}`)
  }

  // The immutable fidelity fixture links both names to one executable.
  // Replay its sh case with Apple's /bin/sh executable as the link target.
  const before = passed.length
  run([fidelity], ['--test-name-pattern=^the macOS stand-in sh '], '/bin/sh')
  assert.deepEqual(passed.slice(before), [{
    file: fidelity, name: 'the macOS stand-in sh matches recorded macOS /bin/sh errexit behaviour',
  }])
} finally {
  const summary = Object.entries(counts).map(([key, count]) => `${count} ${key}`).join(', ')
  console.log(summary)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `macOS target shells: ${summary}\n`)
}
