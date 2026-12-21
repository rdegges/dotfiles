import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { render } from '../roles/render.mjs'

test('Claude model and effort follow local changes and resets across applies', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'claude-model-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const settings = join(home, '.claude/settings.json')
  const read = () => JSON.parse(render('dot_claude/settings.json.tmpl', {}, home))
  const fresh = read()
  assert.ok(!('model' in fresh) && !('effortLevel' in fresh))
  mkdirSync(join(home, '.claude'), { recursive: true })

  for (const choice of [{ model: 'opus', effortLevel: 'high' }, { model: 'sonnet' }, { effortLevel: 'low' }, {}]) {
    writeFileSync(settings, JSON.stringify({ ...choice, remoteControlAtStartup: false }))
    assert.deepEqual(read(), { ...fresh, ...choice })
  }
})
