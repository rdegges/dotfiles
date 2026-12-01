import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { testShells } from '../roles/shells.mjs'

const wrapper = fileURLToPath(new URL('../../dot_cron/executable_herdr-server.sh', import.meta.url))
const read = path => readFileSync(path, 'utf8').trim()
const script = `#!/bin/sh
[ "$#" = 5 ] && [ "$1 $2 $3 $4" = '-q /dev/null /bin/sh -c' ] || exit 2
echo "$$" >> "$HOME/scripts"
printf '%s\\n' "$5" > "$HOME/command"
python3 -c 'import os; assert os.path.samestat(os.fstat(0), os.stat("/dev/null"))' || exit 3
shift 2
"$@" &
child=$!
trap 'echo "$$" > "$HOME/hup"; kill -HUP "$child"; wait "$child"; if [ "$CASE" = ignore-hup ]; then exec /bin/sleep 10; fi; exit 0' HUP
wait "$child"
`
const herdr = `#!/bin/sh
if [ "$#" = 0 ]; then
    [ "$PWD" = "$HOME" ] || exit 4
    exec python3 -c '
import os, time
with open("client", "w") as log: print(os.getpid(), file=log)
time.sleep(10)
'
fi
[ "$*" = 'status server --json' ] || exit 5
if [ "$CASE" = already ]; then
    echo '{"running":true,"capabilities":{"detached_server_daemon":false}}'
elif [ ! -f "$HOME/client" ]; then
    echo '{"running":false}'
else
    echo probe >> "$HOME/probes"
    case "$CASE" in
        invalid) echo '{' ;;
        stopped) echo '{"running":false,"capabilities":{"detached_server_daemon":true}}' ;;
        attached) echo '{"running":true,"capabilities":{"detached_server_daemon":false}}' ;;
        hung) echo "$$" > "$HOME/hung"; exec /bin/sleep 10 ;;
        *) echo '{"running":true,"capabilities":{"detached_server_daemon":true}}' ;;
    esac
fi
`
const stty = `#!/bin/sh
echo "$*" >> "$HOME/stty"
case "$*" in
    'rows 50 cols 200') [ "$CASE" != set-fails ] ;;
    size) if [ "$CASE" = wrong-size ]; then echo '0 0'; else echo '50 200'; fi ;;
    *) exit 6 ;;
esac
`
const plutil = `#!/usr/bin/env python3
import json, sys
_, extract, key, raw, expect, kind, output, dest, path = sys.argv
assert (extract, raw, expect, kind, output, dest) == ('-extract', 'raw', '-expect', 'bool', '-o', '-')
with open(path) as f: value = json.load(f)
for part in key.split('.'): value = value[part]
assert type(value) is bool
print(str(value).lower())
if key == 'capabilities.detached_server_daemon' and value:
    open('ready', 'w').close()
`

function run(t, shell, scenario, success) {
  const home = mkdtempSync(join(tmpdir(), 'herdr login '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const path = name => join(home, name)
  const bin = path('bin')
  mkdirSync(bin)
  mkdirSync(path('.cron/logs'), { recursive: true })
  const marker = path('.cron/logs/herdr-server.FAILED')
  writeFileSync(marker, 'stale')
  const stub = (name, body) => writeFileSync(join(bin, name), body, { mode: 0o755 })
  if (scenario !== 'missing') stub('herdr', herdr)
  stub('script', script)
  stub('stty', stty)
  stub('plutil', plutil)
  stub('sleep', '#!/bin/sh\n[ "$1" = 1 ] || exit 1\necho tick >> "$HOME/ticks"\n[ ! -f "$HOME/ready" ] || echo tick >> "$HOME/grace"\nexec /bin/sleep 0.05\n')
  for (const name of ['pkill', 'killall']) stub(name, '#!/bin/sh\necho "$0 $*" >> "$HOME/unsafe"\nexit 1\n')
  const result = spawnSync(shell, [wrapper], {
    cwd: '/', input: 'not /dev/null', encoding: 'utf8', timeout: 8000,
    env: { HOME: home, PATH: bin + ':/usr/bin:/bin', CASE: scenario, TERM: 'xterm-256color' },
  })
  assert.ifError(result.error)
  assert.equal(result.status, success ? 0 : 1, result.stdout + result.stderr)
  assert.equal(existsSync(marker), !success)
  if (!success) assert.match(read(marker), /herdr-server: .+ \(see ~\/.cron\/logs\/herdr-server\.log\)/)
  assert.equal(existsSync(path('.cron/logs/herdr-server.ok')), success)
  assert.equal(existsSync(path('unsafe')), false)
  return { path, log: result.stdout + result.stderr }
}

for (const shell of ['sh', 'bash']) {
  const check = (name, fn) => testShells(name, fn, shell)
  check('missing herdr writes FAILED', (t, shell) => {
    const { path, log } = run(t, shell, 'missing', false)
    assert.match(log, /herdr not found/)
    assert.equal(existsSync(path('scripts')), false)
  })
  check('a running server is left alone regardless of its capabilities', (t, shell) => {
    const { path, log } = run(t, shell, 'already', true)
    assert.match(log, /already running; left alone/)
    assert.equal(existsSync(path('scripts')), false)
  })
  for (const scenario of ['ready', 'stopped', 'attached', 'invalid', 'hung', 'ignore-hup']) {
    check('detached server readiness and client cleanup: ' + scenario, (t, shell) => {
      const { path } = run(t, shell, scenario, ['ready', 'ignore-hup'].includes(scenario))
      assert.equal(read(path('command')), 'stty rows 50 cols 200 && [ "$(stty size)" = "50 200" ] && exec herdr; exit 97')
      assert.equal(read(path('stty')), 'rows 50 cols 200\nsize')
      const pid = read(path('scripts'))
      assert.match(pid, /^\d+$/)
      const client = Number(read(path('client')))
      assert.notEqual(client, Number(pid))
      assert.equal(read(path('hup')), pid)
      assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' })
      assert.throws(() => process.kill(client, 0), { code: 'ESRCH' })
      assert.ok(existsSync(path('probes')))
      if (scenario === 'hung') assert.throws(() => process.kill(Number(read(path('hung'))), 0), { code: 'ESRCH' })
      const ticks = read(path('ticks')).split('\n').length
      if (['stopped', 'attached', 'invalid', 'hung'].includes(scenario)) assert.ok(ticks >= 30 && ticks <= 36, String(ticks))
      if (scenario === 'ignore-hup') assert.equal(read(path('grace')).split('\n').length, 5)
    })
  }
  for (const scenario of ['set-fails', 'wrong-size']) {
    check('pty size fails closed: ' + scenario, (t, shell) => {
      const { path } = run(t, shell, scenario, false)
      assert.equal(read(path('stty')), scenario === 'set-fails' ? 'rows 50 cols 200' : 'rows 50 cols 200\nsize')
      assert.equal(existsSync(path('client')), false)
    })
  }
}
