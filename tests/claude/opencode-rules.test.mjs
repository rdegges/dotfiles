// chezmoi installs opencode and links ~/.config/opencode/AGENTS.md to
// ~/.agents/AGENTS.md.
//
// Run from the repo root (chezmoi is needed; without it every test FAILS, it
// does not skip):
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'sh -c "$(curl -fsLS get.chezmoi.io)" -- -b /usr/local/bin && node --test tests/claude/'
//
// What a pass proves: a real apply replaces a symlinked AGENTS.md instead of
// writing through it, chezmoi manages nothing else under ~/.config/opencode,
// and the Brewfile installs opencode from homebrew-core only. It says nothing
// about how opencode reads the file; that needs a live session.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const SOURCE = new URL('../../', import.meta.url).pathname

test('Brewfile installs opencode from homebrew-core, not the v1 tap', () => {
  const lines = readFileSync(join(SOURCE, 'dot_brew/Brewfile'), 'utf8').split('\n')
  assert.ok(lines.includes('brew "opencode"'))
  assert.ok(!lines.some((l) => !l.startsWith('#') && l.includes('anomalyco/tap')), 'anomalyco/tap ships OpenCode 1 and would install a second copy')
})

// A real apply, run twice, with a seeded HOME.

function applied(work, seed, check) {
  const home = mkdtempSync(join(tmpdir(), 'opencode-rules-'))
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
}

const OPENCODE_DIR = '.config/opencode'

for (const work of [false, true]) {
  test(`work=${work}: apply replaces a ~/.config/opencode/AGENTS.md symlink instead of writing through it`, () => {
    applied(
      work,
      (home) => {
        mkdirSync(join(home, 'Code/rdegges/site'), { recursive: true })
        writeFileSync(join(home, 'Code/rdegges/site/AGENTS.md'), 'project rules\n')
        mkdirSync(join(home, OPENCODE_DIR), { recursive: true })
        symlinkSync(join(home, 'Code/rdegges/site/AGENTS.md'), join(home, OPENCODE_DIR, 'AGENTS.md'))
      },
      (home, pass) => {
        assert.equal(readFileSync(join(home, 'Code/rdegges/site/AGENTS.md'), 'utf8'), 'project rules\n', `pass ${pass}: apply wrote through the link`)
        assert.equal(readlinkSync(join(home, OPENCODE_DIR, 'AGENTS.md')), '../../.agents/AGENTS.md', `pass ${pass}: old link survived`)
      },
    )
  })

  test(`work=${work}: chezmoi manages ~/.config/opencode/AGENTS.md and nothing else under ~/.config/opencode`, () => {
    const home = mkdtempSync(join(tmpdir(), 'opencode-rules-'))
    try {
      const r = spawnSync(
        'chezmoi',
        ['--source', SOURCE, '--destination', home, '--override-data', JSON.stringify({ work }), 'managed', '--include=files,symlinks'],
        { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } },
      )
      assert.ifError(r.error)
      assert.equal(r.status, 0, `chezmoi managed exited ${r.status}: ${r.stderr}`)
      const lines = r.stdout.split('\n')
      assert.ok(lines.includes('.claude/CLAUDE.md'), 'list is missing a known target')
      assert.deepEqual(lines.filter((l) => l.startsWith(`${OPENCODE_DIR}/`)), [`${OPENCODE_DIR}/AGENTS.md`])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
}

// Every brew/cask/tap entry that could put an `opencode` binary on PATH. The
// tap's opencode-v2 formula declares conflicts_with "opencode", and the old
// sst/tap name redirects to the same tap, so either would break `brew bundle`.
test('Brewfile has exactly one opencode entry and no tap that also ships one', () => {
  const entries = readFileSync(join(SOURCE, 'dot_brew/Brewfile'), 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => !l.startsWith('#'))
    .map((l) => l.match(/^(brew|cask|tap)\s+"([^"]+)"/))
    .filter(Boolean)
    .map(([, kind, name]) => ({ kind, name }))
  assert.ok(entries.length > 20, `only ${entries.length} entries parsed`)
  const opencode = entries.filter(({ kind, name }) => kind !== 'tap' && /(^|\/)opencode(-v\d+)?$/.test(name))
  assert.deepEqual(opencode, [{ kind: 'brew', name: 'opencode' }])
  const taps = entries.filter(({ kind, name }) => kind === 'tap' && /^(anomalyco|sst)\//.test(name))
  assert.deepEqual(taps, [])
})

// run_onchange_ scripts re-run only when their rendered text changes. The
// Brewfile hash in the script is what makes this Brewfile edit install opencode.
test('install-packages script embeds the current Brewfile hash and bundles ~/.brew/Brewfile on darwin', () => {
  const home = mkdtempSync(join(tmpdir(), 'opencode-rules-'))
  try {
    const r = spawnSync(
      'chezmoi',
      ['--source', SOURCE, '--destination', home, '--override-data', JSON.stringify({ work: false, chezmoi: { os: 'darwin' } }), 'execute-template'],
      { encoding: 'utf8', input: readFileSync(join(SOURCE, 'run_onchange_install-packages.sh.tmpl'), 'utf8'), env: { PATH: process.env.PATH, HOME: home } },
    )
    assert.ifError(r.error)
    assert.equal(r.status, 0, `chezmoi execute-template exited ${r.status}: ${r.stderr}`)
    const sha = createHash('sha256').update(readFileSync(join(SOURCE, 'dot_brew/Brewfile'))).digest('hex')
    assert.ok(r.stdout.includes(`# ~/.brew/Brewfile hash: ${sha}\n`), JSON.stringify(r.stdout.slice(0, 120)))
    assert.ok(r.stdout.includes('brew bundle --file=~/.brew/Brewfile'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
