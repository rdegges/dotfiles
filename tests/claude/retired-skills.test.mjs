// .chezmoiremove deletes the deployed copies of skills that were deleted from
// the source: codex-computer-use, codex-delegation and verification-gates.
//
// Run from the repo root (chezmoi is needed; without it every test FAILS, it
// does not skip):
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'sh -c "$(curl -fsLS get.chezmoi.io)" -- -b /usr/local/bin && node --test tests/claude/retired-skills.test.mjs'
//
// What a pass proves: for work=false and work=true, a real apply (twice,
// scripts off) deletes each retired skill folder from ~/.claude/skills and the
// verification-gates link from ~/.agents/skills, and keeps a skill that is not
// managed. It does not prove that no other file still names these skills.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SOURCE = new URL('../../', import.meta.url).pathname
const RETIRED = ['codex-computer-use', 'codex-delegation', 'verification-gates']

for (const work of [false, true]) {
  test(`work=${work}: apply deletes the retired skill copies and keeps an unmanaged skill`, () => {
    const home = mkdtempSync(join(tmpdir(), 'retired-skills-'))
    try {
      for (const n of [...RETIRED, 'mine']) {
        mkdirSync(join(home, '.claude/skills', n), { recursive: true })
        writeFileSync(join(home, '.claude/skills', n, 'SKILL.md'), `---\nname: ${n}\n---\n`)
      }
      mkdirSync(join(home, '.agents/skills'), { recursive: true })
      symlinkSync('../../.claude/skills/verification-gates', join(home, '.agents/skills/verification-gates'))
      for (const pass of [1, 2]) {
        const r = spawnSync(
          'chezmoi',
          ['--source', SOURCE, '--destination', home, '--override-data', JSON.stringify({ work }), '--no-tty', 'apply', '--force', '--exclude=scripts,externals'],
          { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } },
        )
        assert.ifError(r.error)
        assert.equal(r.status, 0, `chezmoi apply pass ${pass} (work=${work}) exited ${r.status}: ${r.stderr}`)
        for (const n of RETIRED) assert.ok(!existsSync(join(home, '.claude/skills', n)), `pass ${pass}: ~/.claude/skills/${n} survived`)
        assert.throws(() => lstatSync(join(home, '.agents/skills/verification-gates')), { code: 'ENOENT' }, `pass ${pass}: verification-gates link survived`)
        assert.equal(readFileSync(join(home, '.claude/skills/mine/SKILL.md'), 'utf8'), '---\nname: mine\n---\n', `pass ${pass}: unmanaged skill changed`)
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
}
