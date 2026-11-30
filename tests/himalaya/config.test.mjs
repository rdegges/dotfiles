// dot_config/himalaya/config.toml.tmpl: the Himalaya accounts. Every account
// renders on every machine except snyk, which needs work = true. Passwords stay
// in the macOS Keychain; the config only names the `security` command.
//
// Run from the repo root (chezmoi is needed; without it every test FAILS, it
// does not skip. The real-binary tests need himalaya and skip without it). The
// config uses the v1 format, so the v1 tests need a v1 binary:
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'sh -c "$(curl -fsLS get.chezmoi.io)" -- -b /usr/local/bin &&
//      curl -fsSL "https://github.com/pimalaya/himalaya/releases/download/v1.2.0/himalaya.$(uname -m)-linux.tgz" |
//        tar -xz -C /usr/local/bin himalaya &&
//      node --test tests/himalaya/'
//
// To run the latest-release test, install what run_once_install-himalaya.sh.tmpl
// installs instead (from an empty directory: the installer's unquoted tr
// arguments glob against the current directory):
//   cd /tmp && curl -sSL https://raw.githubusercontent.com/pimalaya/himalaya/master/install.sh | PREFIX=/usr/local sh
//
// What a pass proves, for this source tree with a throwaway HOME:
// - With work = true and work = false the template renders valid TOML; the only
//   difference between the two is the snyk account; a missing work value stops
//   the render.
// - icloud is the only default, so a bare `himalaya` command never moves to
//   another account.
// - Every account has the same shape: IMAP and SMTP share one login and one
//   Keychain command, which names that login; ports match their encryption; no
//   account sets a raw password key.
// - The icloud, hardlyfunny, social, and aihackers accounts read and send
//   through the same Fastmail settings: one IMAP and one SMTP backend, one
//   login, one Keychain item, and the INBOX/Sent/Drafts/Trash folder aliases.
//   The aihackers account has exactly the agreed Fastmail settings. Each of
//   the four keeps its own From address, signature, and save-copy, and snyk
//   keeps its Gmail settings and himalaya-snyk item.
// - The README Email section tells you to store exactly the Keychain items a
//   work=false render reads.
// - With work = true and work = false the render names neither mail.me.com nor
//   the himalaya-icloud Keychain item.
// - A real v1 himalaya binary, if present, accepts the render without running
//   `security`, and when `security` refuses it stops with an error on the right
//   Keychain item: the default account, hardlyfunny, social, and aihackers all
//   ask for the Fastmail item, and it lists all four with IMAP and SMTP.
// A pass does not prove that Fastmail accepts the login, that the folder names
// exist on the server, or that SMTP sends. Those were tested by hand. It also does
// not prove that a fresh machine can use the config (#66), or that no password
// value appears anywhere in the template. The binary
// tests put only a refusing `security` stub on PATH, so they cannot read the
// Keychain and have no password to send.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SOURCE = new URL('../../', import.meta.url).pathname
const TEMPLATE = readFileSync(join(SOURCE, 'dot_config/himalaya/config.toml.tmpl'), 'utf8')

function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'himalaya-config-'))
  try {
    return fn(home)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

function chezmoi(home, data, input) {
  const dataFile = join(home, 'data.json')
  writeFileSync(dataFile, JSON.stringify(data))
  const r = spawnSync('chezmoi', ['--source', SOURCE, '--destination', home, '--override-data-file', dataFile, 'execute-template'], {
    encoding: 'utf8',
    input,
    env: { PATH: process.env.PATH, HOME: home },
  })
  assert.ifError(r.error)
  return r
}

function render(home, work) {
  const r = chezmoi(home, { work }, TEMPLATE)
  assert.equal(r.status, 0, `render work=${work} exited ${r.status}: ${r.stderr}`)
  return r.stdout
}

// chezmoi's own TOML parser, so these tests need no second runtime.
function parse(home, toml) {
  const file = join(home, 'rendered.toml')
  writeFileSync(file, toml)
  const r = chezmoi(home, { work: false }, `{{ include ${JSON.stringify(file)} | fromToml | toJson }}`)
  assert.equal(r.status, 0, `rendered TOML did not parse: ${r.stderr}`)
  return JSON.parse(r.stdout)
}

const accountsFor = (work) => withHome((home) => parse(home, render(home, work)).accounts)
const WORK_VALUES = [true, false]
const FASTMAIL_CMD = 'security find-generic-password -s himalaya-fastmail -a rdegges@sent.com -w'
const FASTMAIL_ACCOUNTS = ['icloud', 'hardlyfunny', 'social', 'aihackers']
const FASTMAIL = {
  aliases: { inbox: 'INBOX', sent: 'Sent', drafts: 'Drafts', trash: 'Trash' },
  backend: {
    type: 'imap',
    host: 'imap.fastmail.com',
    port: 993,
    encryption: { type: 'tls' },
    login: 'rdegges@sent.com',
    auth: { type: 'password', cmd: FASTMAIL_CMD },
  },
  send: {
    type: 'smtp',
    host: 'smtp.fastmail.com',
    port: 465,
    encryption: { type: 'tls' },
    login: 'rdegges@sent.com',
    auth: { type: 'password', cmd: FASTMAIL_CMD },
  },
}

function allKeys(value, path = []) {
  if (value === null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([k, v]) => [[...path, k].join('.'), ...allKeys(v, [...path, k])])
}

const keychainServices = (accounts) =>
  new Set(Object.values(accounts).map((a) => a.backend.auth.cmd.match(/ -s (\S+) /)?.[1]))

for (const work of WORK_VALUES) {
  test(`work=${work}: render leaves no template syntax behind`, () => {
    withHome((home) => assert.doesNotMatch(render(home, work), /\{\{|\}\}/))
  })

  test(`work=${work}: icloud is the only default account`, () => {
    const defaults = Object.entries(accountsFor(work)).filter(([, a]) => a.default === true).map(([n]) => n)
    assert.deepEqual(defaults, ['icloud'])
  })

  test(`work=${work}: every account has its own From address`, () => {
    const emails = Object.values(accountsFor(work)).map((a) => a.email)
    assert.equal(new Set(emails).size, emails.length, emails.join(', '))
  })

  test(`work=${work}: every account has IMAP, SMTP, and the four folder aliases`, () => {
    for (const [name, a] of Object.entries(accountsFor(work))) {
      assert.equal(a.backend.type, 'imap', name)
      assert.equal(a.message.send.backend.type, 'smtp', name)
      assert.equal(a.message.send['save-copy'], true, name)
      assert.equal(a['display-name'], 'Randall Degges', name)
      assert.equal(a.folder.aliases.inbox, 'INBOX', name)
      for (const alias of ['sent', 'drafts', 'trash']) {
        assert.ok(a.folder.aliases[alias], `${name}: no ${alias} alias`)
      }
    }
  })

  test(`work=${work}: IMAP and SMTP of each account share a login and read that login's Keychain item`, () => {
    for (const [name, a] of Object.entries(accountsFor(work))) {
      const imap = a.backend
      const smtp = a.message.send.backend
      assert.equal(smtp.login, imap.login, `${name}: logins differ`)
      assert.equal(imap.auth.type, 'password', name)
      assert.equal(smtp.auth.type, 'password', name)
      assert.equal(smtp.auth.cmd, imap.auth.cmd, `${name}: Keychain commands differ`)
      const m = imap.auth.cmd.match(/^security find-generic-password -s (himalaya-[a-z]+) -a (\S+) -w$/)
      assert.ok(m, `${name}: unexpected auth command ${imap.auth.cmd}`)
      assert.equal(m[2], imap.login, `${name}: Keychain account is not the login`)
    }
  })

  test(`work=${work}: every port matches its encryption`, () => {
    const expected = { 993: 'tls', 465: 'tls', 587: 'start-tls' }
    for (const [name, a] of Object.entries(accountsFor(work))) {
      for (const b of [a.backend, a.message.send.backend]) {
        assert.equal(b.encryption.type, expected[b.port], `${name}: ${b.host}:${b.port} uses ${b.encryption.type}`)
      }
    }
  })

  test(`work=${work}: no account sets a password key`, () => {
    for (const key of allKeys(accountsFor(work))) {
      assert.doesNotMatch(key, /(^|\.)(raw|password|passwd|secret|token)$/i, key)
    }
  })

  test(`work=${work}: aihackers has exactly the Fastmail settings`, () => {
    assert.deepEqual(accountsFor(work).aihackers, {
      email: 'randall@aihackers.club',
      'display-name': 'Randall Degges',
      folder: { aliases: { inbox: 'INBOX', sent: 'Sent', drafts: 'Drafts', trash: 'Trash' } },
      backend: {
        type: 'imap',
        host: 'imap.fastmail.com',
        port: 993,
        encryption: { type: 'tls' },
        login: 'rdegges@sent.com',
        auth: { type: 'password', cmd: FASTMAIL_CMD },
      },
      message: {
        send: {
          backend: {
            type: 'smtp',
            host: 'smtp.fastmail.com',
            port: 465,
            encryption: { type: 'tls' },
            login: 'rdegges@sent.com',
            auth: { type: 'password', cmd: FASTMAIL_CMD },
          },
          'save-copy': true,
        },
      },
      signature: 'Randall Degges\nhttps://rdegges.com\n',
    })
  })

  test(`work=${work}: icloud, hardlyfunny, social, and aihackers all use the same Fastmail settings`, () => {
    const accounts = accountsFor(work)
    for (const name of FASTMAIL_ACCOUNTS) {
      const a = accounts[name]
      assert.ok(a, `no ${name} account`)
      assert.deepEqual({ aliases: a.folder.aliases, backend: a.backend, send: a.message.send.backend }, FASTMAIL, name)
    }
  })

  test(`work=${work}: render names no iCloud server or iCloud Keychain item`, () => {
    withHome((home) => {
      const out = render(home, work)
      assert.doesNotMatch(out, /mail\.me\.com/)
      assert.doesNotMatch(out, /himalaya-icloud/)
    })
  })

  // The move to Fastmail changed only where mail goes. A swapped or mistyped From
  // address would send as the wrong identity, and the shared-settings test above
  // does not look at email or signature.
  test(`work=${work}: each Fastmail account keeps its own From address, signature, and save-copy`, () => {
    const accounts = accountsFor(work)
    const from = Object.fromEntries(FASTMAIL_ACCOUNTS.map((n) => [n, accounts[n]?.email]))
    assert.deepEqual(from, {
      icloud: 'r@rdegges.com',
      hardlyfunny: 'randall@hardlyfunny.com',
      social: 'social@hardlyfunny.com',
      aihackers: 'randall@aihackers.club',
    })
    for (const name of FASTMAIL_ACCOUNTS) {
      assert.equal(accounts[name].signature, 'Randall Degges\nhttps://rdegges.com\n', name)
      assert.equal(accounts[name].message.send['save-copy'], true, name)
    }
  })
}

// The Fastmail edit rewrote every personal block next to this one. Pin the work
// account so a stray search-and-replace cannot move it off Gmail or onto the
// Fastmail Keychain item.
test('work=true: snyk keeps Gmail and its own Keychain item', () => {
  const cmd = 'security find-generic-password -s himalaya-snyk -a randall.degges@snyk.io -w'
  const { snyk } = accountsFor(true)
  assert.deepEqual(
    { aliases: snyk.folder.aliases, backend: snyk.backend, send: snyk.message.send.backend },
    {
      aliases: { inbox: 'INBOX', sent: '[Gmail]/Sent Mail', drafts: '[Gmail]/Drafts', trash: '[Gmail]/Trash' },
      backend: {
        type: 'imap',
        host: 'imap.gmail.com',
        port: 993,
        encryption: { type: 'tls' },
        login: 'randall.degges@snyk.io',
        auth: { type: 'password', cmd },
      },
      send: {
        type: 'smtp',
        host: 'smtp.gmail.com',
        port: 587,
        encryption: { type: 'start-tls' },
        login: 'randall.degges@snyk.io',
        auth: { type: 'password', cmd },
      },
    },
  )
})

test('work=true differs from work=false only by the snyk account', () => {
  const { snyk, ...rest } = accountsFor(true)
  assert.equal(snyk.email, 'randall.degges@snyk.io')
  assert.deepEqual(rest, accountsFor(false))
})

test('work=false renders no snyk account or Snyk Keychain item', () => {
  const accounts = accountsFor(false)
  assert.equal(accounts.snyk, undefined)
  assert.doesNotMatch(JSON.stringify(accounts), /snyk/i)
})

test('a missing work value stops the render instead of dropping an account', () => {
  withHome((home) => {
    const r = chezmoi(home, {}, TEMPLATE)
    assert.notEqual(r.status, 0, 'render without work exited 0')
    assert.match(r.stderr, /work/)
    assert.equal(r.stdout, '', 'a failed render wrote output')
  })
})

function readmeEmailSection() {
  const readme = readFileSync(join(SOURCE, 'README.md'), 'utf8')
  const start = readme.indexOf('## Email (Himalaya)')
  assert.notEqual(start, -1, 'README has no Email (Himalaya) section')
  const next = readme.indexOf('\n## ', start + 1)
  return next === -1 ? readme.slice(start) : readme.slice(start, next)
}

// README.md told the next machine that one Keychain item is enough. A wrong step
// here shows up only later, as a failed `himalaya` command on a new host. The
// set of items the README tells you to store must be the set a personal
// (work=false) render reads: a missing step breaks an account, an extra one is
// a stale step for a mailbox the config no longer uses.
test('the README Email section stores exactly the Keychain items a work=false render reads', () => {
  const stored = [...readmeEmailSection().matchAll(/security add-generic-password -U -s (\S+) -a (\S+) -w/g)]
    .map((m) => `${m[1]} ${m[2]}`)
  const read = Object.values(accountsFor(false)).map((a) => {
    const m = a.backend.auth.cmd.match(/ -s (\S+) -a (\S+) -w$/)
    return `${m[1]} ${m[2]}`
  })
  assert.deepEqual([...new Set(stored)].sort(), [...new Set(read)].sort())
})

test('the README Email section names the himalaya-fastmail Keychain item and how to store it', () => {
  assert.match(readmeEmailSection(), /-s himalaya-fastmail -a rdegges@sent\.com/)
})

// Observed 2026-11-01: the installer fetches the latest release, which is v2.2.1,
// and v2 ignores the v1 `backend` table ("its v1 `backend` table is ignored since
// v2"), so every account on a fresh machine fails. Either fix passes: pin the
// install to v1, or move the config to the v2 format. Tracked in #66.
test('PROPOSED CONTRACT: the installer does not fetch an unpinned Himalaya while the config uses the v1 backend table', { todo: true }, () => {
  const installer = readFileSync(join(SOURCE, 'run_once_install-himalaya.sh.tmpl'), 'utf8')
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n')
  const unpinned = /pimalaya\/himalaya\/master\/install\.sh/.test(installer)
  const usesV1Backend = Object.values(accountsFor(false)).some((a) => a.backend?.type)
  assert.ok(!(unpinned && usesV1Backend), 'run_once_install-himalaya.sh.tmpl installs the latest release, and v2 ignores this config\'s backend tables')
})

// The real parser. Only the stub directory is on PATH, so /usr/bin/security is
// out of reach: these tests cannot read the Keychain and hold no password.
const himalayaPath = spawnSync('sh', ['-c', 'command -v himalaya'], { encoding: 'utf8' }).stdout.trim()
const himalayaMajor = himalayaPath ? spawnSync(himalayaPath, ['--version'], { encoding: 'utf8' }).stdout.match(/^himalaya v(\d+)\./)?.[1] : undefined
const skip = himalayaMajor === '1' ? false : `needs himalaya v1 on PATH, found ${himalayaMajor ? `v${himalayaMajor}` : 'none'}`
const skipUnlessNewer = Number(himalayaMajor) >= 2 ? false : 'needs himalaya v2 or newer on PATH'

function withHimalaya(work, fn) {
  withHome((home) => {
    const stub = join(home, 'stub')
    const log = join(home, 'security.log')
    const config = join(home, 'config.toml')
    mkdirSync(stub)
    symlinkSync('/bin/sh', join(stub, 'sh'))
    writeFileSync(join(stub, 'security'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\necho refused >&2\nexit 44\n`)
    chmodSync(join(stub, 'security'), 0o755)
    writeFileSync(log, '')
    writeFileSync(config, render(home, work))
    const run = (...args) => {
      const r = spawnSync(himalayaPath, ['-c', config, ...args], {
        encoding: 'utf8',
        timeout: 30000,
        env: { HOME: home, PATH: stub },
      })
      assert.ifError(r.error)
      return r
    }
    fn(run, () => readFileSync(log, 'utf8'))
  })
}

for (const work of WORK_VALUES) {
  test(`work=${work}: himalaya accepts the config, lists aihackers, keeps icloud default, and runs no security command`, { skip }, () => {
    withHimalaya(work, (run, securityCalls) => {
      const r = run('-o', 'json', 'account', 'list')
      assert.equal(r.status, 0, r.stderr)
      const accounts = JSON.parse(r.stdout)
      assert.deepEqual(accounts.filter((a) => a.default).map((a) => a.name), ['icloud'])
      assert.deepEqual(accounts.find((a) => a.name === 'aihackers'), { name: 'aihackers', backend: 'IMAP, SMTP', default: false })
      assert.equal(accounts.some((a) => a.name === 'snyk'), work)
      assert.equal(securityCalls(), '')
    })
  })
}

test('himalaya -a aihackers asks for the Fastmail item and fails when security refuses', { skip }, () => {
  withHimalaya(false, (run, securityCalls) => {
    const r = run('folder', 'list', '-a', 'aihackers')
    assert.notEqual(r.status, 0, 'folder list succeeded with no password')
    assert.equal(securityCalls(), 'find-generic-password -s himalaya-fastmail -a rdegges@sent.com -w\n')
  })
})

test('himalaya with no -a asks for the Fastmail item', { skip }, () => {
  withHimalaya(false, (run, securityCalls) => {
    const r = run('folder', 'list')
    assert.notEqual(r.status, 0, 'folder list succeeded with no password')
    assert.equal(securityCalls(), 'find-generic-password -s himalaya-fastmail -a rdegges@sent.com -w\n')
  })
})

for (const name of ['hardlyfunny', 'social']) {
  test(`himalaya -a ${name} asks for the Fastmail item`, { skip }, () => {
    withHimalaya(false, (run, securityCalls) => {
      const r = run('folder', 'list', '-a', name)
      assert.notEqual(r.status, 0, 'folder list succeeded with no password')
      assert.equal(securityCalls(), 'find-generic-password -s himalaya-fastmail -a rdegges@sent.com -w\n')
    })
  })
}

test('himalaya lists the four Fastmail accounts with IMAP and SMTP backends', { skip }, () => {
  withHimalaya(false, (run) => {
    const r = run('-o', 'json', 'account', 'list')
    assert.equal(r.status, 0, r.stderr)
    const byName = Object.fromEntries(JSON.parse(r.stdout).map((a) => [a.name, a.backend]))
    for (const name of FASTMAIL_ACCOUNTS) assert.equal(byName[name], 'IMAP, SMTP', name)
  })
})

test('PROPOSED CONTRACT: himalaya v2 or newer finds a backend for aihackers in this config', { skip: skipUnlessNewer, todo: true }, () => {
  withHimalaya(false, (run) => {
    const r = run('--json', 'account', 'list')
    assert.equal(r.status, 0, r.stderr)
    const { backends } = JSON.parse(r.stdout).accounts.find((a) => a.name === 'aihackers')
    assert.notDeepEqual(backends, [], 'himalaya lists aihackers with no backend')
  })
})

test('only legacy manages the mail account file and runs its installer', () => withHome(home => {
  for (const role of ['legacy', 'services', 'agent']) {
    const data = { role, work: false, chezmoi: { os: 'darwin' } }
    const r = spawnSync('chezmoi', ['-S', SOURCE, '-D', home, '--override-data', JSON.stringify(data), 'managed', '--include=files'],
      { env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.split('\n').includes('.config/himalaya/config.toml'), role === 'legacy')
    const hook = chezmoi(home, data, readFileSync(join(SOURCE, 'run_once_install-himalaya.sh.tmpl'), 'utf8'))
    assert.equal(hook.status, 0, hook.stderr)
    assert.equal(Boolean(hook.stdout), role === 'legacy')
  }
}))
