// Codex reads skills from ~/.agents/skills, not ~/.claude/skills. chezmoi links
// ~/.agents/skills/<name> to ../../.claude/skills/<name> (dot_agents/skills/
// symlink_<name>).
//
// Run from the repo root (chezmoi is needed; without it every test FAILS, it
// does not skip):
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'sh -c "$(curl -fsLS get.chezmoi.io)" -- -b /usr/local/bin && node --test tests/claude/'
//
// What a pass proves: for work=false and work=true, every managed
// ~/.agents/skills entry is a symlink to the same-named managed Claude skill;
// work-tracking is linked only on a work machine; and a real forced apply
// (scripts off) turns a stale real ~/.agents/skills/session-trace directory into
// a link whose SKILL.md resolves to ~/.claude/skills/session-trace/SKILL.md,
// while the skills tool's own entries stay as they were. An apply without --force and without a TTY also
// replaces stale copies of every linked skill (as the real ~/.agents/skills
// holds today), exits 0, and `chezmoi verify` passes after it. It does not
// prove that Codex loads the linked skills (that needs a live Codex session),
// or how an apply with a TTY behaves.

import { testShells } from '../roles/shells.mjs'
import { render } from '../roles/render.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SOURCE = new URL('../../', import.meta.url).pathname

function chezmoi(home, work, args, input) {
  const r = spawnSync(
    'chezmoi',
    ['--source', SOURCE, '--destination', home, '--override-data', JSON.stringify({ work }), ...args],
    { encoding: 'utf8', input, env: { PATH: process.env.PATH, HOME: home } },
  )
  assert.ifError(r.error)
  assert.equal(r.status, 0, `chezmoi ${args.join(' ')} (work=${work}) exited ${r.status}: ${r.stderr}`)
  return r.stdout
}

function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'agents-skills-'))
  try {
    return fn(home)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

const managed = (work, kind) => withHome((home) => chezmoi(home, work, ['managed', `--include=${kind}`]).split('\n').filter(Boolean))

const linkedNames = (work) => managed(work, 'symlinks').filter((l) => l.startsWith('.agents/skills/')).map((l) => l.slice('.agents/skills/'.length))

// Terms the skills linked into Codex may not carry: Codex runs no review gates
// and has no Claude tools.
const CODEX_BANNED = ['switch_browser', 'WebFetch', 'WebSearch', 'Bash tool', 'mcp__', 'acceptance-gate', 'red-team-reviewer', '`bdfl`', '`planner`', '`tester`', 'SendMessage']

function skillFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? e.path, e.name))
}

for (const work of [false, true]) {
  test(`work=${work}: every managed ~/.agents/skills entry links to its managed Claude skill`, () => {
    const files = managed(work, 'files')
    const links = managed(work, 'symlinks').filter((l) => l.startsWith('.agents/skills/'))
    assert.ok(links.length >= 2, `only ${links.length} links managed`)
    for (const l of links) {
      const n = l.slice('.agents/skills/'.length)
      const target = readFileSync(join(SOURCE, 'dot_agents/skills', `symlink_${n}`), 'utf8').trim()
      assert.equal(target, `../../.claude/skills/${n}`)
      assert.ok(files.includes(`.claude/skills/${n}/SKILL.md`), `~/.claude/skills/${n}/SKILL.md is not managed`)
    }
    assert.equal(links.includes('.agents/skills/work-tracking'), work, 'work-tracking link must follow the work flag')
    assert.deepEqual(files.filter((f) => f.startsWith('.agents/skills/')), [], 'managed regular files under ~/.agents/skills')
    assert.deepEqual(managed(work, 'dirs').filter((d) => d.startsWith('.agents/skills/')), [], 'managed directories under ~/.agents/skills')
  })

  test(`work=${work}: forced apply replaces a stale copy with a link and leaves the skills tool's entries alone`, () => {
    withHome((home) => {
      const agents = join(home, '.agents/skills')
      mkdirSync(join(agents, 'session-trace'), { recursive: true })
      writeFileSync(join(agents, 'session-trace/SKILL.md'), 'stale copy\n')
      for (const n of ['impeccable', 'use-railway']) {
        mkdirSync(join(agents, n), { recursive: true })
        writeFileSync(join(agents, n, 'SKILL.md'), `${n} from the skills tool\n`)
      }
      mkdirSync(join(home, '.claude/skills'), { recursive: true })
      symlinkSync('../../.agents/skills/impeccable', join(home, '.claude/skills/impeccable'))

      for (const pass of [1, 2]) {
        chezmoi(home, work, ['--no-tty', 'apply', '--force', '--exclude=scripts,externals'])
        for (const n of managed(work, 'symlinks').filter((l) => l.startsWith('.agents/skills/')).map((l) => l.slice('.agents/skills/'.length))) {
          const link = join(agents, n)
          assert.ok(lstatSync(link).isSymbolicLink(), `pass ${pass}: ~/.agents/skills/${n} is not a symlink`)
          assert.equal(realpathSync(join(link, 'SKILL.md')), realpathSync(join(home, '.claude/skills', n, 'SKILL.md')), `pass ${pass}: ${n} resolves elsewhere`)
        }
        assert.ok(lstatSync(join(agents, 'session-trace')).isSymbolicLink(), `pass ${pass}: stale session-trace directory survived`)
        assert.notEqual(readFileSync(join(agents, 'session-trace/SKILL.md'), 'utf8'), 'stale copy\n')
        assert.equal(existsSync(join(agents, 'work-tracking')), work, `pass ${pass}: work-tracking link presence`)
        for (const n of ['impeccable', 'use-railway']) {
          assert.ok(lstatSync(join(agents, n)).isDirectory(), `pass ${pass}: ${n} changed type`)
          assert.equal(readFileSync(join(agents, n, 'SKILL.md'), 'utf8'), `${n} from the skills tool\n`, `pass ${pass}: ${n} changed`)
        }
        assert.equal(readlinkSync(join(home, '.claude/skills/impeccable')), '../../.agents/skills/impeccable', `pass ${pass}: impeccable link changed`)
      }
    })
  })

  test(`work=${work}: apply without --force or a TTY replaces stale copies of every linked skill, then verify passes`, () => {
    withHome((home) => {
      const agents = join(home, '.agents/skills')
      const names = linkedNames(work)
      for (const n of names) {
        mkdirSync(join(agents, n, 'references'), { recursive: true })
        writeFileSync(join(agents, n, 'SKILL.md'), `stale ${n}\n`)
        writeFileSync(join(agents, n, 'references/extra.md'), 'stale extra\n')
      }
      chezmoi(home, work, ['--no-tty', 'apply', '--exclude=scripts,externals'], '')
      for (const n of names) {
        assert.equal(readlinkSync(join(agents, n)), `../../.claude/skills/${n}`, `~/.agents/skills/${n} is not the link`)
        assert.equal(readFileSync(join(agents, n, 'SKILL.md'), 'utf8'), readFileSync(join(home, '.claude/skills', n, 'SKILL.md'), 'utf8'))
        assert.equal(existsSync(join(agents, n, 'references/extra.md')), false, `${n}: stale extra file reachable through the link`)
      }
      chezmoi(home, work, ['verify', '--exclude=scripts,externals', agents])
    })
  })

  // Extends agents-md.test.mjs CLAUDE_ONLY to the skills Codex loads through the links.
  test(`work=${work}: skills linked into Codex name no gate agents or Claude-only tools`, () => {
    const hits = []
    for (const n of linkedNames(work)) {
      for (const f of skillFiles(join(SOURCE, 'dot_claude/skills', n))) {
        const text = readFileSync(f, 'utf8')
        for (const term of CODEX_BANNED) if (text.includes(term)) hits.push(`${f.slice(SOURCE.length)}: ${term}`)
      }
    }
    assert.deepEqual(hits, [])
  })
}

// A script that exits 0 is done for chezmoi, so a failure that only warned was
// never tried again. Legacy Macs that never re-ran init have no role key.
for (const data of [{}, { role: 'legacy' }, { role: 'legacy', work: true }]) {
  testShells('installs pinned tools, then skills; one failure stops nothing but fails the apply ' + JSON.stringify(data), (t, bash) => withHome(home => {
    const script = render('run_onchange_install-tool-versions.sh.tmpl', data)
    mkdirSync(join(home, '.agents'))
    mkdirSync(join(home, '.asdf/shims'), { recursive: true })
    const calls = join(home, 'calls')
    // The last line of each list has no newline. Each stub reads stdin: a tool that did so used to swallow the rest of the list.
    const stub = (tool) => '#!/bin/sh\ncat >/dev/null\nprintf "%s\\n" "' + tool + ' $*" >> "$HOME/calls"\ncase "$*" in *"${FAIL:-none}"*) exit 7 ;; esac\n'
    writeFileSync(join(home, 'asdf'), stub('asdf'), { mode: 0o755 })
    // npx exists only as a shim, as on a new Mac.
    writeFileSync(join(home, '.asdf/shims/npx'), stub('npx'), { mode: 0o755 })
    const run = (env = {}, path = home + ':') => {
      writeFileSync(join(home, '.tool-versions'), '# pins\npython 3.1t\nnodejs 1.2.3')
      writeFileSync(join(home, '.agents/skills.txt'), '# skills\n\none/skill\ntwo/skill')
      writeFileSync(calls, '')
      const r = spawnSync(bash, [], { input: script, encoding: 'utf8', env: { HOME: home, PATH: path + '/usr/bin:/bin', ...env } })
      return { ...r, calls: readFileSync(calls, 'utf8').trim().split('\n') }
    }
    const tools = ['asdf plugin add python', 'asdf install python 3.1t', 'asdf plugin add nodejs', 'asdf install nodejs 1.2.3']
    const skills = ['npx skills add one/skill -g -y', 'npx skills add two/skill -g -y']
    let r = run()
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.calls, [...tools, ...skills])
    for (const [FAIL, message] of [['install python', 'python 3.1t'], ['one/skill', 'skill one/skill']]) {
      r = run({ FAIL })
      assert.equal(r.status, 1, r.stdout)
      assert.deepEqual(r.calls, [...tools, ...skills])
      assert.equal(r.stderr, `install-tool-versions: FAILED: ${message}\n`)
    }
    // `asdf plugin add` fails for a plugin that is already there.
    assert.equal(run({ FAIL: 'plugin add' }).status, 0)
    r = run({}, '')
    assert.equal(r.status, 1)
    assert.deepEqual(r.calls, skills)
    assert.match(r.stderr, /asdf \(not on PATH\)/)
    rmSync(join(home, '.asdf/shims/npx'))
    r = run()
    assert.equal(r.status, 1)
    assert.match(r.stderr, /skills \(npx not on PATH\)/)
  }))
}
