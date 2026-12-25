// chezmoi writes the global rules to ~/.agents/AGENTS.md, links the path each
// agent reads to that file, retires the old top-level ~/AGENTS.md, and deletes
// stale Codex agent copies.
//
// Run from the repo root (chezmoi is needed; without it every test FAILS, it
// does not skip):
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'sh -c "$(curl -fsLS get.chezmoi.io)" -- -b /usr/local/bin && node --test tests/claude/'
//
// What a pass proves: for work=false and work=true, a forced apply (what the
// hourly job runs) replaces the old regular files with relative links to
// ~/.agents/AGENTS.md, on Linux and, in CI, on macOS; rendered .chezmoiremove lists ~/AGENTS.md and
// ~/.codex/agents/*.toml; no source entry renders a top-level ~/AGENTS.md; and
// a real apply (twice) deletes a stale ~/AGENTS.md file or symlink and the
// Codex agent copies while every nested project AGENTS.md and the rest of
// ~/.codex survive. It says nothing about how either agent reads the text.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testShells } from '../roles/shells.mjs'

const SOURCE = new URL('../../', import.meta.url).pathname

function managed(work) {
  const home = mkdtempSync(join(tmpdir(), 'agents-md-'))
  try {
    const r = spawnSync(
      'chezmoi',
      ['--source', SOURCE, '--destination', home, '--override-data', JSON.stringify({ work }), 'managed'],
      { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } },
    )
    assert.ifError(r.error)
    assert.equal(r.status, 0, `chezmoi managed (work=${work}) exited ${r.status}: ${r.stderr}`)
    return r.stdout.split('\n')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// chezmoi renders .chezmoiremove as a template, so the raw file can list a
// pattern that the render drops (an `if`, a comment that swallows it).
test('.chezmoiremove retires the top-level ~/AGENTS.md once rendered', () => {
  const home = mkdtempSync(join(tmpdir(), 'agents-md-'))
  try {
    const r = spawnSync(
      'chezmoi',
      ['--source', SOURCE, '--destination', home, 'execute-template'],
      { encoding: 'utf8', input: readFileSync(join(SOURCE, '.chezmoiremove'), 'utf8'), env: { PATH: process.env.PATH, HOME: home } },
    )
    assert.ifError(r.error)
    assert.equal(r.status, 0, `chezmoi execute-template exited ${r.status}: ${r.stderr}`)
    assert.ok(r.stdout.split('\n').includes('AGENTS.md'), JSON.stringify(r.stdout))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// Seeds a throwaway HOME the way a real one looks (a stale ~/AGENTS.md next
// to project AGENTS.md files the user owns), runs a real apply twice, and
// hands the HOME to check. Scripts and externals stay off: they install
// software and fetch from the network.
function applied(work, seed, check) {
  const home = mkdtempSync(join(tmpdir(), 'agents-md-'))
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

function project(home, dir) {
  mkdirSync(join(home, dir), { recursive: true })
  writeFileSync(join(home, dir, 'AGENTS.md'), `project rules in ${dir}\n`)
}

const LINKS = {
  '.claude/CLAUDE.md': '../.agents/AGENTS.md',
  '.codex/AGENTS.md': '../.agents/AGENTS.md',
  '.config/opencode/AGENTS.md': '../../.agents/AGENTS.md',
}

// testShells is what makes CI run this case on a real Mac; no shell is needed.
testShells('apply replaces the old rules files with links to ~/.agents/AGENTS.md', () => {
  const rules = readFileSync(join(SOURCE, 'dot_agents/AGENTS.md'), 'utf8')
  for (const work of [false, true]) {
    applied(
      work,
      (home) => {
        for (const path of Object.keys(LINKS)) {
          mkdirSync(join(home, path, '..'), { recursive: true })
          writeFileSync(join(home, path), 'old rules\n')
        }
      },
      (home, pass) => {
        assert.ok(lstatSync(join(home, '.agents/AGENTS.md')).isFile(), `pass ${pass}: ~/.agents/AGENTS.md is not a regular file`)
        for (const [path, target] of Object.entries(LINKS)) {
          assert.equal(readlinkSync(join(home, path)), target, `pass ${pass}: ~/${path}`)
          assert.equal(readFileSync(join(home, path), 'utf8'), rules, `pass ${pass}: ~/${path}`)
        }
      },
    )
  }
})

for (const work of [false, true]) {
  test(`work=${work}: no source entry renders a top-level ~/AGENTS.md`, () => {
    const targets = managed(work)
    // A real target proves the list is not empty for some unrelated reason.
    assert.ok(targets.includes('.codex/AGENTS.md'), 'chezmoi managed does not list .codex/AGENTS.md')
    assert.ok(!targets.includes('AGENTS.md'))
  })

  test(`work=${work}: apply deletes a stale ~/AGENTS.md and keeps every nested AGENTS.md`, () => {
    applied(
      work,
      (home) => {
        writeFileSync(join(home, 'AGENTS.md'), 'stale copy\n')
        project(home, 'Code/rdegges/site')
        project(home, 'Code/work/snyk/cli')
        project(home, '.config/thing')
      },
      (home, pass) => {
        assert.ok(!existsSync(join(home, 'AGENTS.md')), `pass ${pass}: ~/AGENTS.md survived`)
        for (const dir of ['Code/rdegges/site', 'Code/work/snyk/cli', '.config/thing']) {
          assert.equal(readFileSync(join(home, dir, 'AGENTS.md'), 'utf8'), `project rules in ${dir}\n`, `pass ${pass}: ${dir}/AGENTS.md changed`)
        }
        assert.match(readFileSync(join(home, '.codex/AGENTS.md'), 'utf8'), /^## Context\n/, `pass ${pass}: ~/.codex/AGENTS.md not applied`)
      },
    )
  })

  test(`work=${work}: apply removes a ~/AGENTS.md symlink but not the file it points at`, () => {
    applied(
      work,
      (home) => {
        project(home, 'Code/rdegges/site')
        symlinkSync(join(home, 'Code/rdegges/site/AGENTS.md'), join(home, 'AGENTS.md'))
      },
      (home, pass) => {
        assert.throws(() => lstatSync(join(home, 'AGENTS.md')), { code: 'ENOENT' }, `pass ${pass}: ~/AGENTS.md link survived`)
        assert.equal(readFileSync(join(home, 'Code/rdegges/site/AGENTS.md'), 'utf8'), 'project rules in Code/rdegges/site\n')
      },
    )
  })

  test(`work=${work}: apply on a HOME with no ~/AGENTS.md creates none`, () => {
    applied(work, () => {}, (home, pass) => {
      assert.throws(() => lstatSync(join(home, 'AGENTS.md')), { code: 'ENOENT' }, `pass ${pass}: apply created ~/AGENTS.md`)
    })
  })
}

// chezmoi deletes the Codex agent copies that older installs left behind.
const AGENT_COPIES = ['architect', 'bdfl', 'planner', 'red-team-reviewer', 'tester']

test('.chezmoiremove deletes the Codex agent copies once rendered', () => {
  const home = mkdtempSync(join(tmpdir(), 'agents-md-'))
  try {
    const r = spawnSync(
      'chezmoi',
      ['--source', SOURCE, '--destination', home, 'execute-template'],
      { encoding: 'utf8', input: readFileSync(join(SOURCE, '.chezmoiremove'), 'utf8'), env: { PATH: process.env.PATH, HOME: home } },
    )
    assert.ifError(r.error)
    assert.equal(r.status, 0, `chezmoi execute-template exited ${r.status}: ${r.stderr}`)
    assert.ok(r.stdout.split('\n').includes('.codex/agents/*.toml'), JSON.stringify(r.stdout))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

for (const work of [false, true]) {
  test(`work=${work}: apply deletes ~/.codex/agents/*.toml and keeps the rest of ~/.codex`, () => {
    applied(
      work,
      (home) => {
        mkdirSync(join(home, '.codex/agents/nested'), { recursive: true })
        for (const n of AGENT_COPIES) writeFileSync(join(home, '.codex/agents', `${n}.toml`), `name = "${n}"\n`)
        writeFileSync(join(home, '.codex/agents/notes.md'), 'mine\n')
        writeFileSync(join(home, '.codex/agents/nested/keep.toml'), 'mine\n')
        writeFileSync(join(home, '.codex/AGENTS.md'), 'stale\n')
        writeFileSync(join(home, '.codex/config.toml'), '')
      },
      (home, pass) => {
        for (const n of AGENT_COPIES) {
          assert.throws(() => lstatSync(join(home, '.codex/agents', `${n}.toml`)), { code: 'ENOENT' }, `pass ${pass}: ${n}.toml survived`)
        }
        assert.ok(lstatSync(join(home, '.codex/agents')).isDirectory(), `pass ${pass}: ~/.codex/agents is gone`)
        assert.equal(readFileSync(join(home, '.codex/agents/notes.md'), 'utf8'), 'mine\n', `pass ${pass}: notes.md changed`)
        assert.equal(readFileSync(join(home, '.codex/agents/nested/keep.toml'), 'utf8'), 'mine\n', `pass ${pass}: nested .toml changed`)
        assert.ok(readFileSync(join(home, '.codex/AGENTS.md'), 'utf8').startsWith('## Context\n'), `pass ${pass}: ~/.codex/AGENTS.md not applied`)
        const config = spawnSync('chezmoi', ['--source', SOURCE, '--destination', home, '--override-data', JSON.stringify({ work }), 'execute-template'], {
          encoding: 'utf8',
          input: readFileSync(join(SOURCE, '.chezmoitemplates/codex-config.toml'), 'utf8'),
          env: { PATH: process.env.PATH, HOME: home },
        })
        assert.equal(config.status, 0, config.stderr)
        assert.equal(readFileSync(join(home, '.codex/config.toml'), 'utf8'), config.stdout, `pass ${pass}: ~/.codex/config.toml not applied`)
      },
    )
  })
}

const SOURCE_AGENTS = readdirSync(join(SOURCE, 'dot_claude/agents'))
  .filter((f) => f.endsWith('.md'))
  .map((f) => f.slice(0, -3))

for (const work of [false, true]) {
  test(`work=${work}: apply deletes a Codex .toml copy of every agent the source manages`, () => {
    assert.ok(SOURCE_AGENTS.length >= 8, `only ${SOURCE_AGENTS.length} agents under dot_claude/agents`)
    applied(
      work,
      (home) => {
        mkdirSync(join(home, '.codex/agents'), { recursive: true })
        for (const n of SOURCE_AGENTS) writeFileSync(join(home, '.codex/agents', `${n}.toml`), `name = "${n}"\n`)
      },
      (home, pass) => {
        assert.deepEqual(readdirSync(join(home, '.codex/agents')), [], `pass ${pass}: agent copies survived`)
        for (const n of SOURCE_AGENTS) assert.ok(existsSync(join(home, '.claude/agents', `${n}.md`)), `pass ${pass}: ~/.claude/agents/${n}.md not applied`)
      },
    )
  })

  // Observed chezmoi behavior, pinned so a change to it is noticed: the
  // pattern follows a symlinked ~/.codex/agents into its target and deletes
  // .toml files there, and it deletes a directory named *.toml with its
  // contents. Neither shape exists on the real machine today (eight regular
  // files); this records the blast radius the .chezmoiremove comment omits.
  test(`work=${work}: .codex/agents/*.toml blast radius (symlinked dir, *.toml dir)`, () => {
    applied(
      work,
      (home) => {
        mkdirSync(join(home, 'elsewhere'), { recursive: true })
        writeFileSync(join(home, 'elsewhere/mine.toml'), 'mine\n')
        writeFileSync(join(home, 'elsewhere/keep.md'), 'mine\n')
        mkdirSync(join(home, '.codex'), { recursive: true })
        symlinkSync(join(home, 'elsewhere'), join(home, '.codex/agents'))
      },
      (home, pass) => {
        assert.ok(lstatSync(join(home, '.codex/agents')).isSymbolicLink(), `pass ${pass}: symlink replaced`)
        assert.ok(!existsSync(join(home, 'elsewhere/mine.toml')), `pass ${pass}: chezmoi no longer follows the symlink`)
        assert.equal(readFileSync(join(home, 'elsewhere/keep.md'), 'utf8'), 'mine\n')
      },
    )
    applied(
      work,
      (home) => {
        mkdirSync(join(home, '.codex/agents/dir.toml'), { recursive: true })
        writeFileSync(join(home, '.codex/agents/dir.toml/inner'), 'mine\n')
      },
      (home, pass) => {
        assert.ok(!existsSync(join(home, '.codex/agents/dir.toml')), `pass ${pass}: chezmoi no longer removes a *.toml directory`)
      },
    )
  })
}
