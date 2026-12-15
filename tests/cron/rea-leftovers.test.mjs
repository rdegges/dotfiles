// .chezmoiremove deletes what REA (npm package rea-agents) left in ~: its
// install in every asdf Node version, its asdf shims, and its
// reverse-engineer-anything skill folders.
//
// Run from the repo root (chezmoi is needed; without it every test FAILS, it
// does not skip):
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'sh -c "$(curl -fsLS get.chezmoi.io)" -- -b /usr/local/bin && node --test tests/cron/rea-leftovers.test.mjs'
//
// What a pass proves: for work=false and work=true, a real apply (twice,
// scripts off) deletes those REA files from three Node versions and both skill
// folders, and keeps the rest of each Node version and the other skills. It
// does not prove that no MCP client still lists an "rea" server: no client
// file is touched.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SOURCE = new URL('../../', import.meta.url).pathname
const VERSIONS = ['22.23.1', '26.4.0', '26.13.1']

function seed(home) {
  const shims = join(home, '.asdf/shims')
  mkdirSync(shims, { recursive: true })
  for (const n of ['rea', 'rea-agents', 'node']) writeFileSync(join(shims, n), '#!/bin/sh\n')
  for (const v of VERSIONS) {
    const dir = join(home, '.asdf/installs/nodejs', v)
    mkdirSync(join(dir, 'bin'), { recursive: true })
    mkdirSync(join(dir, 'lib/node_modules/rea-agents/scripts'), { recursive: true })
    mkdirSync(join(dir, 'lib/node_modules/npm'), { recursive: true })
    writeFileSync(join(dir, 'lib/node_modules/rea-agents/scripts/rea.mjs'), '// rea\n')
    writeFileSync(join(dir, 'lib/node_modules/npm/package.json'), '{}\n')
    writeFileSync(join(dir, 'bin/node'), 'node\n')
    symlinkSync('../lib/node_modules/rea-agents/scripts/rea.mjs', join(dir, 'bin/rea'))
    symlinkSync('../lib/node_modules/rea-agents/scripts/rea.mjs', join(dir, 'bin/rea-agents'))
  }
  for (const root of ['.claude/skills', '.agents/skills']) {
    mkdirSync(join(home, root, 'reverse-engineer-anything/references'), { recursive: true })
    writeFileSync(join(home, root, 'reverse-engineer-anything/SKILL.md.rea.backup'), 'backup\n')
    mkdirSync(join(home, root, 'mine'), { recursive: true })
    writeFileSync(join(home, root, 'mine/SKILL.md'), 'mine\n')
  }
}

function check(home, pass) {
  const gone = (p) => assert.ok(!existsSync(join(home, p)), `pass ${pass}: ~/${p} survived`)
  gone('.asdf/shims/rea')
  gone('.asdf/shims/rea-agents')
  assert.ok(existsSync(join(home, '.asdf/shims/node')), `pass ${pass}: node shim is gone`)
  for (const v of VERSIONS) {
    const dir = `.asdf/installs/nodejs/${v}`
    gone(`${dir}/bin/rea`)
    gone(`${dir}/bin/rea-agents`)
    gone(`${dir}/lib/node_modules/rea-agents`)
    assert.equal(readFileSync(join(home, dir, 'bin/node'), 'utf8'), 'node\n', `pass ${pass}: Node ${v} binary changed`)
    assert.ok(existsSync(join(home, dir, 'lib/node_modules/npm/package.json')), `pass ${pass}: npm in Node ${v} is gone`)
  }
  for (const root of ['.claude/skills', '.agents/skills']) {
    gone(`${root}/reverse-engineer-anything`)
    assert.equal(readFileSync(join(home, root, 'mine/SKILL.md'), 'utf8'), 'mine\n', `pass ${pass}: ${root}/mine changed`)
  }
}

for (const work of [false, true]) {
  test(`work=${work}: apply deletes REA's installs, shims and skill folders and keeps the rest`, () => {
    const home = mkdtempSync(join(tmpdir(), 'rea-leftovers-'))
    try {
      seed(home)
      for (const pass of [1, 2]) {
        const r = spawnSync(
          'chezmoi',
          ['--source', SOURCE, '--destination', home, '--override-data', JSON.stringify({ work }), '--no-tty', 'apply', '--force', '--exclude=scripts,externals'],
          { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } },
        )
        assert.ifError(r.error)
        assert.equal(r.status, 0, `chezmoi apply pass ${pass} (work=${work}) exited ${r.status}: ${r.stderr}`)
        check(home, pass)
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
}
