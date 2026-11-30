// Node emits a synthetic pass for an empty file. Only a registered test has
// an entryFile. The final summary is absent if the stream ends prematurely.
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { relative } from 'node:path'

export default async function* report(events) {
  const files = new Set()
  const skipped = []
  const failures = []
  const passed = []
  let counts
  for await (const { type, data } of events) {
    if (type === 'test:summary' && !data.file) counts = data.counts
    if (type !== 'test:pass' && type !== 'test:fail') continue
    const file = relative(process.cwd(), data.entryFile ?? data.file)
    if (data.entryFile && !data.skip) files.add(file)
    if (data.entryFile && type === 'test:pass' && !data.skip && !data.todo) passed.push({ file, name: data.name })
    if (data.skip) skipped.push({ file, name: data.name, reason: data.skip })
    if (type === 'test:fail' && !data.todo) {
      failures.push(`${file}:${data.line} ${data.name}`)
      console.error(failures.at(-1), data.details.error)
    }
  }
  yield JSON.stringify({ files: [...files], counts, skipped, failures, passed })
}

const newerCase = 'PROPOSED CONTRACT: himalaya v2 or newer finds a backend for aihackers in this config'
const himalaya = 'tests/himalaya/config.test.mjs'
export const fidelity = 'tests/roles/macos-shell-fidelity.test.mjs'
export const macosCases = JSON.parse(readFileSync(new URL('./macos-cases.json', import.meta.url), 'utf8'))
const privateChecks = [
  ['tests/skills/audit-media.test.mjs', 'no private host name from PRIVATE_HOSTS_FILE is in the skill or this test file', 'PRIVATE_HOSTS_FILE'],
  ['tests/skills/update-homelab.test.mjs', 'no private name from PRIVATE_NAMES_FILE is in the skill or this test file', 'PRIVATE_NAMES_FILE'],
]

if (import.meta.main) {
  const [suite, newer] = process.argv.slice(2).map((path) => JSON.parse(readFileSync(path, 'utf8')))
  const disk = globSync('tests/**/*.test.mjs').sort()
  assert.ok(disk.length, 'no test files found')
  const counts = suite.counts
  console.log(`Test files on disk: ${disk.length}; executed: ${suite.files.length}; macOS-only: 1`)
  console.log(`Main suite: ${counts.passed} passed, ${counts.failed} failed, ${counts.cancelled} cancelled, ${counts.skipped} skipped, ${counts.todo} TODO`)
  console.log(`Himalaya v2+ probe: ${newer.counts.passed} passed, ${newer.counts.failed} failed, ${newer.counts.skipped} skipped, ${newer.counts.todo} TODO`)
  for (const failure of [...suite.failures, ...newer.failures]) console.log(`FAIL ${failure}`)
  for (const { file, name, reason } of suite.skipped) console.log(`SKIP ${file} — ${name} (${reason})`)

  assert.ok(disk.includes(fidelity))
  assert.deepEqual(suite.files.sort(), disk.filter(file => file !== fidelity), 'each Linux test file must run a registered test')
  assert.equal(counts.skipped, suite.skipped.length)
  assert.deepEqual(newer.files, [himalaya])
  assert.equal(newer.counts.tests, 1)
  assert.equal(newer.counts.skipped, 0)
  assert.equal(newer.counts.passed + newer.counts.todo, 1, 'the v2+ probe must execute')

  const macos = []
  for (const { file, name, reason } of suite.skipped) {
    if (macosCases[file]?.includes(name)) {
      assert.equal(reason, file === fidelity ? 'CRC_MACOS_SH is unset (run tests/run-in-docker.sh)' : 'CRC_MACOS_SH is unset')
      macos.push(JSON.stringify([file, name]))
      continue
    }
    if (file === himalaya && name === newerCase && reason === 'needs himalaya v2 or newer on PATH') continue
    assert.ok(privateChecks.some(([path, title, variable]) =>
      file === path && name === title && reason === `${variable} not set (see the comment above this test)`
    ), `unexpected skip: ${file} — ${name}: ${reason}`)
  }
  const expected = Object.entries(macosCases).flatMap(([file, names]) => names.map(name => JSON.stringify([file, name])))
  assert.deepEqual(macos.sort(), expected.sort(), 'Docker must skip exactly the named macOS cases')
  console.log(`Named macOS skips: ${macos.length}`)
  assert.equal(counts.failed + counts.cancelled + newer.counts.failed + newer.counts.cancelled, 0)
}
