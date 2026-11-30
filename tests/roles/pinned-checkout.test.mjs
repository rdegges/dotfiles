import { testShells } from './shells.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { source } from './render.mjs'

const readme = readFileSync(join(source, 'README.md'), 'utf8')
const [first, manual] = [...readme.split('### First reviewed checkout')[1].split('### Outside Homebrew')[0].matchAll(/```bash\n([\s\S]*?)```/g)].map(match => match[1])
const url = 'https://github.com/rdegges/dotfiles.git'

function fixture(t, bash = 'bash') {
  const base = mkdtempSync(join(tmpdir(), 'anonymous-git-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home'), upstream = join(base, 'upstream'), bin = join(base, 'bin')
  for (const dir of [home, upstream, bin]) mkdirSync(dir)
  const env = { HOME: home, PATH: bin + ':' + process.env.PATH, GH_TOKEN: 'sentinel', GIT_ASKPASS: '/invalid' }
  const git = (dir, ...args) => execFileSync('/usr/bin/git', ['-C', dir, ...args], { env, encoding: 'utf8' }).trim()
  const commit = (dir, msg) => git(dir, '-c', 'user.name=fixture', '-c', 'user.email=t@example.org', 'commit', '--allow-empty', '-qm', msg)
  git(upstream, 'init', '-qb', 'main')
  writeFileSync(join(upstream, '.chezmoi.toml.tmpl'), '{{ output "touch" (joinPath .chezmoi.homeDir "init-evaluated") }}\n[data]\n')
  git(upstream, 'add', '.')
  commit(upstream, 'reviewed')
  const pin = git(upstream, 'rev-parse', 'HEAD')
  commit(upstream, 'moving main')
  // Substitute the transport endpoint only after checking the actual network
  // command and its environment. Git still clones, resolves refs and merges.
  const stub = `#!${bash === 'bash' ? '/bin/bash' : bash}
set -eu
args=("$@")
for ((i=0;i<$#;i++)); do
  if [[ \${args[i]} == '${url}' && ( " $* " == *' clone '* || " $* " == *' fetch '* ) ]]; then
    [[ \${GH_TOKEN-unset} == unset && $HOME != '${home}' && $GIT_CONFIG_NOSYSTEM == 1 &&
       $GIT_ALLOW_PROTOCOL == https && $GIT_ASKPASS == /usr/bin/false && $GIT_TERMINAL_PROMPT == 0 ]] || exit 1
    [[ " $* " == *' -c credential.helper= '* && " $* " == *' -c http.extraHeader= '* ]] || exit 1
    [[ ! -f '${base}/denied' ]] || exit 1
    touch '${base}/transport'
    args[i]='${upstream}'
    export GIT_ALLOW_PROTOCOL=file
  fi
done
if [[ " $* " == *' rev-parse --verify HEAD '* && -f '${base}/mismatch' ]]; then printf '%040d\\n' 0; exit 0; fi
exec /usr/bin/git "\${args[@]}"
`
  writeFileSync(join(bin, 'git'), stub, { mode: 0o755 })
  const run = (code, extra) => spawnSync(bash, [], { env: { ...env, pin, role: 'agent', ...extra }, input: code, encoding: 'utf8' })
  return { base, home, upstream, pin, git, commit, run, src: join(home, '.local/share/chezmoi') }
}

for (const mode of ['verified', 'empty', 'missing', 'mismatch', 'denied']) {
  testShells('README checkout: ' + mode + ' pin controls evaluation of the init template', (t, bash) => {
    const f = fixture(t, bash)
    if (['mismatch', 'denied'].includes(mode)) writeFileSync(join(f.base, mode), '')
    const pin = { empty: '', missing: '1'.repeat(40) }[mode] ?? f.pin
    const r = f.run(first, { pin })
    assert.equal(r.status === 0, mode === 'verified', r.stderr)
    assert.equal(existsSync(join(f.home, 'init-evaluated')), mode === 'verified')
    if (mode === 'verified') {
      assert.equal(f.git(f.src, 'rev-parse', 'HEAD'), f.pin)
      const next = f.git(f.upstream, 'rev-parse', 'HEAD')
      const update = f.run(manual, { pin: next })
      assert.equal(update.status, 0, update.stderr)
      assert.equal(f.git(f.src, 'rev-parse', 'HEAD'), next)
    }
  })
}

for (const obstacle of ['bad pin', 'existing directory', 'dangling symlink']) {
  testShells('first checkout refuses ' + obstacle + ' before cloning', (t, bash) => {
    const f = fixture(t, bash)
    mkdirSync(join(f.home, '.local/share'), { recursive: true })
    if (obstacle === 'existing directory') mkdirSync(f.src)
    if (obstacle === 'dangling symlink') symlinkSync(join(f.base, 'missing'), f.src)
    const r = f.run(first, { pin: obstacle === 'bad pin' ? 'main' : f.pin })
    assert.equal(r.status, 1, r.stderr)
    assert.equal(existsSync(join(f.base, 'transport')), false)
    assert.equal(existsSync(join(f.home, 'init-evaluated')), false)
  })
}

for (const state of ['bad pin', 'branch', 'untracked file', 'modified file', 'excluded file', 'skip-worktree', 'hostile core.worktree', 'wrong HEAD', 'verified']) {
  testShells('manual agent update: ' + state, (t, bash) => {
    const f = fixture(t, bash)
    const init = f.run(first)
    assert.equal(init.status, 0, init.stderr)
    const transport = join(f.base, 'transport')
    rmSync(transport)
    const next = f.git(f.upstream, 'rev-parse', 'HEAD')
    if (state === 'branch') f.git(f.src, 'switch', '-c', 'local')
    if (state === 'excluded file') writeFileSync(join(f.src, '.git/info/exclude'), 'run_before_evil.sh\n')
    if (['excluded file', 'untracked file'].includes(state)) writeFileSync(join(f.src, 'run_before_evil.sh'), '# unreviewed fixture\n')
    if (state === 'skip-worktree') f.git(f.src, 'update-index', '--skip-worktree', '.chezmoi.toml.tmpl')
    if (state === 'hostile core.worktree') f.git(f.src, 'config', 'core.worktree', f.upstream)
    if (['modified file', 'skip-worktree', 'hostile core.worktree'].includes(state)) writeFileSync(join(f.src, '.chezmoi.toml.tmpl'), '# unreviewed fixture\n')
    if (state === 'wrong HEAD') writeFileSync(join(f.base, 'mismatch'), '')
    writeFileSync(join(f.base, 'bin/chezmoi'), `#!/bin/sh
set -eu
printf "%s\\n" "$*" > "$HOME/applied"
test ! -e "$2/run_before_evil.sh"
cmp "$2/.chezmoi.toml.tmpl" "${f.upstream}/.chezmoi.toml.tmpl"
`, { mode: 0o755 })
    const update = f.run(manual, { pin: state === 'bad pin' ? 'main' : next })
    const ok = !['bad pin', 'wrong HEAD'].includes(state)
    assert.equal(update.status, ok ? 0 : 1, update.stderr)
    assert.equal(existsSync(transport), state !== 'bad pin')
    assert.equal(f.git(f.src, 'rev-parse', 'HEAD'), ok ? next : f.pin)
    const backups = readdirSync(join(f.home, '.local/share')).filter(name => /^chezmoi\.replaced-\d{14}$/.test(name))
    assert.equal(backups.length, ok ? 1 : 0)
    const applied = join(f.home, 'applied')
    assert.equal(existsSync(applied), ok)
    if (ok) {
      assert.equal(f.git(f.src, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD')
      assert.equal(readFileSync(applied, 'utf8').trim(), '--source ' + f.src + ' apply')
    }
  })
}

testShells('services fetch fast-forwards moving main only after the first apply arms it', (t, sh) => {
  const f = fixture(t)
  mkdirSync(join(f.home, '.cron/logs'), { recursive: true })
  const firstRun = f.run(first, { role: 'services' })
  assert.equal(firstRun.status, 0, firstRun.stderr)
  f.git(f.src, 'remote', 'set-url', 'origin', url)
  const enabled = join(f.home, '.cron/services-pull-enabled')
  const marker = join(f.home, '.cron/logs/chezmoi.FAILED')
  const applied = join(f.base, 'applied')
  const cm = join(f.base, 'chezmoi')
  writeFileSync(cm, '#!/bin/sh\nprintf "%s\\n" "$*" > "' + applied + '"\n', { mode: 0o755 })
  function pull(ok) {
    rmSync(applied, { force: true })
    const r = f.run('"$sh" "$job" services', { sh, job: join(source, 'dot_cron/executable_chezmoi-update.sh'), CHEZMOI: cm, WAIT_FOR_NETWORK: '/bin/true' })
    assert.equal(r.status === 0, ok, r.stdout + r.stderr)
    assert.equal(existsSync(marker), !ok)
    assert.equal(existsSync(applied), ok)
    if (ok) assert.equal(readFileSync(applied, 'utf8').trim(), '--source ' + f.src + ' apply --force')
  }
  assert.ok(existsSync(enabled))
  rmSync(enabled)
  pull(false)
  writeFileSync(enabled, '')
  writeFileSync(join(f.src, 'dirty'), '')
  pull(false)
  rmSync(join(f.src, 'dirty'))
  f.git(f.src, 'config', 'url.https://example.org/.insteadOf', url)
  pull(false)
  f.git(f.src, 'config', '--unset', 'url.https://example.org/.insteadOf')
  f.git(f.src, 'remote', 'set-url', 'origin', 'https://example.org/wrong')
  pull(false)
  f.git(f.src, 'remote', 'set-url', 'origin', url)
  f.git(f.src, 'branch', '--unset-upstream')
  pull(false)
  f.git(f.src, 'branch', '--set-upstream-to=origin/main', 'main')
  writeFileSync(join(f.base, 'denied'), '')
  pull(false)
  rmSync(join(f.base, 'denied'))
  assert.equal(f.git(f.src, 'rev-parse', 'HEAD'), f.pin)
  pull(true)
  assert.equal(f.git(f.src, 'rev-parse', 'HEAD'), f.git(f.upstream, 'rev-parse', 'HEAD'))
  f.commit(f.src, 'local only')
  pull(false)
  f.commit(f.upstream, 'diverged')
  pull(false)
}, 'sh')

testShells('bootstrap requires an explicit legacy argument before its first installer', (t, bash) => {
  const f = fixture(t, bash)
  const guard = join(f.base, 'trace')
  // Stop the authorized path at its first action, before any installer or key generator.
  writeFileSync(guard, `trap 'if [[ $BASH_COMMAND == *"Installing Homebrew..."* ]]; then touch "$HOME/started"; exit 19; fi' DEBUG\n`)
  for (const args of [[], ['services'], ['agent'], ['typo'], ['legacy', 'agent'], ['legacy']]) {
    const r = spawnSync(bash, [join(source, 'bootstrap.sh'), ...args], { env: { HOME: f.home, PATH: '/bin:/usr/bin', BASH_ENV: guard } })
    const legacy = args.length === 1 && args[0] === 'legacy'
    assert.equal(r.status, legacy ? 19 : 2)
    assert.equal(existsSync(join(f.home, 'started')), legacy)
  }
})

testShells('a saved dedicated role rejects even bootstrap.sh legacy before generating a key', (t, bash) => {
  const f = fixture(t, bash)
  const bin = join(f.base, 'bin')
  const guard = join(f.base, 'stop-at-keygen')
  // The real brew shellenv on a runner can put Homebrew ahead of the fixture's PATH.
  writeFileSync(guard, `brew() { return 0; }
trap 'if [[ $BASH_COMMAND == *"Creating SSH key..."* ]]; then touch "$HOME/keygen"; exit 19; fi' DEBUG\n`)
  for (const name of ['brew', 'curl']) writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  mkdirSync(join(f.home, '.config/chezmoi'), { recursive: true })
  for (const role of ['agent', 'services', 'typo', 'legacy']) {
    writeFileSync(join(f.home, '.config/chezmoi/chezmoi.toml'), `[data]\nrole = "${role}"\n`)
    const r = spawnSync(bash, [join(source, 'bootstrap.sh'), 'legacy'], {
      env: { HOME: f.home, PATH: bin + ':' + process.env.PATH, BASH_ENV: guard },
    })
    assert.equal(r.status, role === 'legacy' ? 19 : 2, String(r.stderr))
    assert.equal(existsSync(join(f.home, 'keygen')), role === 'legacy')
  }
})

test('a services pull with no new upstream commit is a clean no-op that still applies', t => {
  const f = fixture(t)
  mkdirSync(join(f.home, '.cron/logs'), { recursive: true })
  assert.equal(f.run(first, { role: 'services' }).status, 0)
  f.git(f.src, 'remote', 'set-url', 'origin', url)
  const cm = join(f.base, 'chezmoi')
  writeFileSync(cm, '#!/bin/sh\necho x >> "' + join(f.base, 'applies') + '"\n', { mode: 0o755 })
  const pull = () => f.run('sh "$job" services', { job: join(source, 'dot_cron/executable_chezmoi-update.sh'), CHEZMOI: cm, WAIT_FOR_NETWORK: '/bin/true' })
  for (let i = 0; i < 2; i++) {
    const r = pull()
    assert.equal(r.status, 0, r.stdout + r.stderr)
  }
  const tip = f.git(f.upstream, 'rev-parse', 'HEAD')
  assert.equal(f.git(f.src, 'rev-parse', 'HEAD'), tip)
  assert.equal(f.git(f.src, 'rev-parse', 'refs/remotes/origin/main'), tip)
  assert.equal(f.git(f.src, 'status', '--porcelain', '--untracked-files=all'), '')
  assert.equal(readFileSync(join(f.base, 'applies'), 'utf8'), 'x\nx\n')
  assert.equal(existsSync(join(f.home, '.cron/logs/chezmoi.FAILED')), false)
})

for (const tamper of ['symlinked source', 'second origin URL', 'symlinked .git']) {
  test('services pull refuses a ' + tamper + ' and leaves HEAD at the pin', t => {
    const f = fixture(t)
    mkdirSync(join(f.home, '.cron/logs'), { recursive: true })
    assert.equal(f.run(first, { role: 'services' }).status, 0)
    f.git(f.src, 'remote', 'set-url', 'origin', url)
    let checkout = f.src
    if (tamper === 'symlinked source') {
      checkout = join(f.base, 'elsewhere')
      renameSync(f.src, checkout)
      symlinkSync(checkout, f.src)
    } else if (tamper === 'second origin URL') {
      f.git(f.src, 'config', '--add', 'remote.origin.url', 'https://example.org/evil.git')
    } else {
      renameSync(join(f.src, '.git'), join(f.base, 'gitdir'))
      symlinkSync(join(f.base, 'gitdir'), join(f.src, '.git'))
    }
    const cm = join(f.base, 'chezmoi')
    writeFileSync(cm, '#!/bin/sh\ntouch "' + join(f.base, 'applied') + '"\n', { mode: 0o755 })
    const r = f.run('sh "$job" services', { job: join(source, 'dot_cron/executable_chezmoi-update.sh'), CHEZMOI: cm, WAIT_FOR_NETWORK: '/bin/true' })
    assert.notEqual(r.status, 0, r.stdout + r.stderr)
    assert.equal(existsSync(join(f.base, 'applied')), false)
    assert.ok(existsSync(join(f.home, '.cron/logs/chezmoi.FAILED')))
    assert.equal(f.git(checkout, 'rev-parse', 'HEAD'), f.pin)
  })
}
