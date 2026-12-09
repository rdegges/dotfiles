// Behaviour tests for the NNTP greeting probe of the audit-media skill.
//
// Run from the repo root (node:latest ships python3 and openssl):
//   docker run --rm -v "$PWD":/w -w /w node:latest node --test tests/skills/
//
// What a pass proves: run as the skill runs it (`python3 -I -` with the script
// on stdin), the probe opens TLS with a certificate and host-name check, reads
// only the greeting, sends exactly `QUIT\r\n`, and sends nothing before the
// greeting; it classes 200 and 201 as up, 400 and 502 as busy, a refused port,
// a failed name lookup, a timeout, a silent server, a wrong-name certificate,
// and a self-signed certificate as down, and a mix as flaky; it prints only
// host, port, class, and median ms, never the greeting text; bad arguments exit
// 2 with no output; and the 2 min total limit is the default, and a run that
// hits it reports unprobed. The stubs are local TLS servers with a test CA. A
// pass says nothing about a real usenet provider, the tunnel, or the Python in
// the SABnzbd container. These tests fail, never skip, when python3 or openssl
// is missing.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const probeFile = fileURLToPath(new URL('../../dot_claude/skills/audit-media/nntp_greeting_probe.py', import.meta.url))
const have = (bin) => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0
const LINE = /^localhost \d+ (up|busy|down|flaky|unprobed) (\d+|-)$/

let dir
const stubs = []

function openssl(args) {
  const r = spawnSync('openssl', args, { cwd: dir, encoding: 'utf8' })
  assert.equal(r.status, 0, `openssl ${args[0]} failed: ${r.stderr}`)
}

// A test CA, a leaf for localhost, a leaf for another name, and a self-signed
// leaf for localhost. The extensions meet the strict X.509 checks of new Python.
function makeCerts() {
  const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
  openssl(['req', '-x509', ...ec, '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=probe test CA',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'])
  for (const [name, san] of [['good', 'localhost'], ['wrong', 'wrong-name.invalid']]) {
    openssl(['req', ...ec, '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${san}`])
    writeFileSync(join(dir, `${name}.ext`), [
      'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature', 'extendedKeyUsage=serverAuth',
      `subjectAltName=DNS:${san}`, 'subjectKeyIdentifier=hash', 'authorityKeyIdentifier=keyid',
    ].join('\n'))
    openssl(['x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial',
      '-out', `${name}.pem`, '-days', '2', '-extfile', `${name}.ext`])
  }
  openssl(['req', '-x509', ...ec, '-keyout', 'self.key', '-out', 'self.pem', '-days', '2', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost'])
}

// One TLS NNTP stub. Modes: a comma list of greeting codes (one per connection,
// the last one repeats), `silent` (TLS, then no greeting), or `hang` (TCP accept,
// no TLS). Each TLS connection appends the bytes it received to the record file.
const STUB = String.raw`
import json, socket, ssl, sys, threading
cert, key, mode, record = sys.argv[1:5]
srv = socket.create_server(("localhost", 0))
print(srv.getsockname()[1], flush=True)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
lock = threading.Lock()

def handle(conn, n):
    conn.settimeout(30)
    if mode == "hang":
        try:
            while conn.recv(4096):
                pass
        except OSError:
            pass
        conn.close()
        return
    got = b""
    try:
        tls = ctx.wrap_socket(conn, server_side=True)
        if mode != "silent":
            codes = mode.split(",")
            tls.sendall(codes[min(n, len(codes) - 1)].encode() + b" stub-greeting-marker ready\r\n")
        while True:
            chunk = tls.recv(4096)
            if not chunk:
                break
            got += chunk
    except OSError:
        pass
    finally:
        conn.close()
        with lock, open(record, "a") as f:
            f.write(json.dumps({"n": n, "got": got.decode("latin-1")}) + "\n")

n = 0
while True:
    conn, _ = srv.accept()
    threading.Thread(target=handle, args=(conn, n), daemon=True).start()
    n += 1
`

async function startStub(mode, cert = 'good') {
  const record = join(dir, `record-${stubs.length}.jsonl`)
  const child = spawn('python3', ['-I', join(dir, 'stub.py'), join(dir, `${cert}.pem`), join(dir, `${cert}.key`), mode, record],
    { stdio: ['ignore', 'pipe', 'inherit'] })
  stubs.push(child)
  const port = await new Promise((resolve, reject) => {
    let out = ''
    child.stdout.on('data', (d) => {
      out += d
      if (out.includes('\n')) resolve(Number(out.trim()))
    })
    child.on('exit', (code) => reject(new Error(`stub exited with ${code}`)))
  })
  return { port, record }
}

// The records of the stub, after `count` connections have ended (the stub
// writes a record when the probe closes, which can lag the probe's exit).
async function records(record, count) {
  for (let i = 0; i < 100; i++) {
    if (existsSync(record)) {
      const lines = readFileSync(record, 'utf8').trim().split('\n').filter(Boolean)
      if (lines.length >= count) return lines.map((l) => JSON.parse(l))
    }
    await sleep(50)
  }
  assert.fail(`the stub recorded fewer than ${count} connections`)
}

// Run the probe the way the skill does: the script on stdin, isolated mode.
function runProbe(args) {
  return new Promise((resolve) => {
    const child = spawn('python3', ['-I', '-', ...args], {
      env: { ...process.env, SSL_CERT_FILE: join(dir, 'ca.pem') }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(readFileSync(probeFile))
  })
}

// Import the probe as a module, for the cases that need short limits.
const HARNESS = String.raw`
import importlib.util, inspect, json, ssl, sys, time
path, ca, endpoints, total, per_try = sys.argv[1:6]
spec = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
ctx = ssl.create_default_context(cafile=ca)
eps = [(h, int(p)) for h, p in (e.rsplit(":", 1) for e in endpoints.split())] if endpoints else []
start = time.monotonic()
out = mod.probe(eps, total_limit=float(total), try_timeout=float(per_try), context=ctx)
print(json.dumps({
    "results": [[h, p, c, m] for h, p, c, m in out],
    "elapsed": time.monotonic() - start,
    "TOTAL_LIMIT_S": mod.TOTAL_LIMIT_S,
    "TRIES": mod.TRIES,
    "default_total": inspect.signature(mod.probe).parameters["total_limit"].default,
}))
`

function harness(endpoints, total, perTry) {
  // -B: an import must not write a __pycache__ folder into the skill folder.
  const r = spawnSync('python3', ['-I', '-B', join(dir, 'harness.py'), probeFile, join(dir, 'ca.pem'), endpoints.join(' '), String(total), String(perTry)],
    { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}

function freePort() {
  const r = spawnSync('python3', ['-I', '-c', 'import socket; s = socket.create_server(("localhost", 0)); print(s.getsockname()[1]); s.close()'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return Number(r.stdout.trim())
}

before(() => {
  // Fail, never skip: without these tools the probe is untested.
  assert.ok(have('python3'), 'python3 is not installed')
  assert.ok(have('openssl'), 'openssl is not installed')
  dir = mkdtempSync(join(tmpdir(), 'nntp-probe-'))
  writeFileSync(join(dir, 'stub.py'), STUB)
  writeFileSync(join(dir, 'harness.py'), HARNESS)
  makeCerts()
})

after(() => {
  for (const s of stubs) s.kill()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

for (const [code, cls] of [['200', 'up'], ['201', 'up'], ['400', 'busy'], ['502', 'busy']]) {
  test(`a ${code} greeting in each try is ${cls}; the stub gets exactly QUIT, and the greeting text is never printed`, async () => {
    const { port, record } = await startStub(code)
    const r = await runProbe([`localhost:${port}`])
    assert.equal(r.status, 0, r.stderr)
    const lines = r.stdout.trim().split('\n')
    assert.equal(lines.length, 1)
    assert.match(lines[0], LINE)
    assert.equal(lines[0].split(' ')[2], cls)
    assert.match(lines[0].split(' ')[3], /^\d+$/, 'a greeting gives a median time')
    assert.doesNotMatch(r.stdout + r.stderr, /stub-greeting-marker|ready/)
    const recs = await records(record, 3)
    assert.equal(recs.length, 3, 'the probe makes 3 tries')
    for (const rec of recs) assert.equal(rec.got, 'QUIT\r\n')
  })
}

test('a mix of greetings is flaky', async () => {
  const { port, record } = await startStub('200,502,200')
  const r = await runProbe([`localhost:${port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim().split(' ')[2], 'flaky')
  for (const rec of await records(record, 3)) assert.equal(rec.got, 'QUIT\r\n')
})

test('a refused port is down, with no median time', async () => {
  const port = freePort()
  const r = await runProbe([`localhost:${port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), `localhost ${port} down -`)
})

test('a name that does not resolve is down', async () => {
  const r = await runProbe(['no-such-host.invalid:563'])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), 'no-such-host.invalid 563 down -')
})

test('a certificate for another name is down, and the probe sends nothing', async () => {
  const { port, record } = await startStub('200', 'wrong')
  const r = await runProbe([`localhost:${port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), `localhost ${port} down -`)
  for (const rec of await records(record, 3)) assert.equal(rec.got, '')
})

test('a self-signed certificate is down, and the probe sends nothing', async () => {
  const { port, record } = await startStub('200', 'self')
  const r = await runProbe([`localhost:${port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), `localhost ${port} down -`)
  for (const rec of await records(record, 3)) assert.equal(rec.got, '')
})

test('a silent server (TLS, then no greeting) is down, and the probe sends nothing to it', async () => {
  const { port, record } = await startStub('silent')
  const out = harness([`localhost:${port}`], 30, 0.5)
  assert.deepEqual(out.results, [['localhost', port, 'down', null]])
  for (const rec of await records(record, 3)) assert.equal(rec.got, '')
})

test('a server that never finishes the TLS handshake times out, and is down', async () => {
  const { port } = await startStub('hang')
  const out = harness([`localhost:${port}`], 30, 0.5)
  assert.deepEqual(out.results, [['localhost', port, 'down', null]])
})

test('the total limit is 2 min by default, and an endpoint that it cuts off is unprobed', async () => {
  const { port } = await startStub('hang')
  // 3 tries of 0.5 s fit in the 1.7 s limit. The second endpoint gets only the
  // 0.2 s that is left, so the limit, not the endpoint, ends its first try.
  const out = harness([`localhost:${port}`, `localhost:${port}`], 1.7, 0.5)
  assert.equal(out.TOTAL_LIMIT_S, 120)
  assert.equal(out.default_total, 120)
  assert.equal(out.TRIES, 3)
  assert.deepEqual(out.results, [['localhost', port, 'down', null], ['localhost', port, 'unprobed', null]])
  assert.ok(out.elapsed < 1.7 + 0.5, `the run took ${out.elapsed} s, past the total limit`)
  const up = await startStub('200')
  const none = harness([`localhost:${up.port}`], 0, 0.5)
  assert.deepEqual(none.results, [['localhost', up.port, 'unprobed', null]])
})

test('bad arguments exit 2 with no output (cannot evaluate)', async () => {
  for (const args of [[], ['localhost'], ['localhost:0'], ['localhost:70000'], ['bad host:563'], ['-x:563']]) {
    const r = await runProbe(args)
    assert.equal(r.status, 2, `args ${JSON.stringify(args)}`)
    assert.equal(r.stdout, '')
  }
})

test('the probe runs leave no __pycache__ folder in the skill folder', () => {
  assert.ok(!existsSync(new URL('../../dot_claude/skills/audit-media/__pycache__', import.meta.url)))
})
