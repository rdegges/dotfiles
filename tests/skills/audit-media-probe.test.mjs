// Behaviour tests for the NNTP greeting probe of the audit-media skill.
//
// Run from the repo root (node:latest ships python3 and openssl):
//   docker run --rm -v "$PWD":/w -w /w node:latest node --test tests/skills/
//
// What a pass proves: run as the skill runs it (`python3 -I -` with the script
// on stdin), the probe opens TLS with a certificate and host-name check, reads
// only the greeting, sends exactly `QUIT\r\n`, and sends nothing before the
// greeting; it classes 200 and 201 as up, 400 and a 502 that names a
// connection limit as busy, a refused port, a failed name lookup, a timeout, a
// silent server, a wrong-name certificate, a self-signed certificate, a connect
// with no route (ENETUNREACH, EHOSTUNREACH), and a 502 that names no connection
// limit as down, and a mix as flaky; only the first line of a 502 counts, case
// and a hyphen after the code do not matter, a 400 is busy whatever its text,
// and a try set is one class only when every try gives that class (a 400 and a
// limit 502 agree; a plain 502 agrees with a failed try); it prints only host, port, class,
// and median ms, never the greeting text, and flushes each line as soon as its
// endpoint is done; bad arguments, non-ASCII port digits included, exit 2 with
// no output, and so do more than 10 endpoints; the total limit is 30 s of try
// time for each endpoint, so a blocked exit gives every endpoint down; a run
// that hits the limit reports unprobed, and neither a slow name lookup nor several silent addresses hold a
// try past its limit; IPv4 addresses come first, and each address gets a share
// of the try, so a silent first address does not make a greeting one down. The
// lookup cases replace only getaddrinfo. The stubs are local TLS servers with a test CA. A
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
// the last one repeats), `silent` (TLS, then no greeting), `hang` (TCP accept,
// no TLS), `plain` (a greeting with no TLS), `close` (TLS, then close), `junk`
// (TLS, then a line that is not an NNTP greeting), `drip` (a 200 greeting
// sent one byte at a time), or a JSON list of whole greeting lines (one per
// connection, the last one repeats; `silent` sends no greeting). Each TLS
// connection appends the bytes it received to the record file.
const STUB = String.raw`
import json, socket, ssl, sys, threading, time
cert, key, mode, record = sys.argv[1:5]
srv = socket.create_server(("localhost", 0))
print(srv.getsockname()[1], flush=True)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
lock = threading.Lock()

def handle(conn, n):
    conn.settimeout(30)
    if mode == "plain":
        # A plain-text NNTP port: a greeting with no TLS.
        got = b""
        try:
            conn.sendall(b"200 stub-greeting-marker ready\r\n")
            while True:
                chunk = conn.recv(4096)
                if not chunk:
                    break
                got += chunk
        except OSError:
            pass
        conn.close()
        with lock, open(record, "a") as f:
            f.write(json.dumps({"n": n, "got": got.decode("latin-1")}) + "\n")
        return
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
        if mode == "close":
            tls.close()
        elif mode == "junk":
            tls.sendall(b"stub-greeting-marker hello\r\n")
        elif mode == "drip":
            for b in b"200 stub-greeting-marker ready\r\n":
                tls.sendall(bytes([b]))
                time.sleep(0.005)
        elif mode.startswith("["):
            lines = json.loads(mode)
            line = lines[min(n, len(lines) - 1)]
            if line != "silent":
                tls.sendall(line.encode() + b"\r\n")
        elif mode != "silent":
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
    "limits": [mod.total_limit_for(n) for n in (1, 5, 10)],
    "TRIES": mod.TRIES,
    "TRY_TIMEOUT_S": mod.TRY_TIMEOUT_S,
    "MAX_ENDPOINTS": mod.MAX_ENDPOINTS,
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

// Import the probe with a stand-in resolver: `localhost:1` resolves to the
// listed addresses, in order. `hole` is a local listener whose accept queue is
// full, so a connect to it hangs as a dropped SYN does. An optional delay makes
// each lookup slow, as a resolver that waits on a dead DNS server does. The
// sockets, TLS, and stubs stay real; only name resolution is replaced.
const RESOLVER = String.raw`
import importlib.util, json, socket, ssl, sys, time
path, ca, spec_json = sys.argv[1:4]
spec = json.loads(spec_json)
holes = []
def hole():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    s.listen(0)
    port = s.getsockname()[1]
    for _ in range(3):
        c = socket.socket()
        c.setblocking(False)
        try:
            c.connect(("127.0.0.1", port))
        except BlockingIOError:
            pass
        holes.append(c)
    holes.append(s)
    return port
addrs = []
for a in spec["addrs"]:
    port = hole() if a == "hole" else a
    addrs.append((socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port)))
time.sleep(0.2)
real = socket.getaddrinfo
def fake(host, port, *rest, **kw):
    if host == "localhost" and port == 1:
        time.sleep(spec.get("dns_delay", 0))
        return addrs
    return real(host, port, *rest, **kw)
socket.getaddrinfo = fake
m = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(m)
m.loader.exec_module(mod)
ctx = ssl.create_default_context(cafile=ca)
start = time.monotonic()
out = mod.probe([("localhost", 1)], total_limit=spec["total"], try_timeout=spec["per_try"], context=ctx)
print(json.dumps({"results": [[h, p, c, ms] for h, p, c, ms in out], "elapsed": time.monotonic() - start}))
`

function resolver(spec) {
  const r = spawnSync('python3', ['-I', '-B', join(dir, 'resolver.py'), probeFile, join(dir, 'ca.pem'), JSON.stringify(spec)],
    { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}

before(() => {
  // Fail, never skip: without these tools the probe is untested.
  assert.ok(have('python3'), 'python3 is not installed')
  assert.ok(have('openssl'), 'openssl is not installed')
  dir = mkdtempSync(join(tmpdir(), 'nntp-probe-'))
  writeFileSync(join(dir, 'stub.py'), STUB)
  writeFileSync(join(dir, 'harness.py'), HARNESS)
  writeFileSync(join(dir, 'resolver.py'), RESOLVER)
  makeCerts()
})

after(() => {
  for (const s of stubs) s.kill()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

for (const [code, cls] of [['200', 'up'], ['201', 'up'], ['400', 'busy']]) {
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

// A 502 is busy only when its first line names a connection limit. Any other
// 502 (an IP ban, an account block, no text at all) is down.
const GREETINGS_502 = [
  ['502 Too many connections', 'busy'],
  ['502 too many simultaneous connections', 'busy'],
  ['502 Connection limit reached', 'busy'],
  ['502 Maximum number of connections exceeded', 'busy'],
  ['502 max connections reached', 'busy'],
  ['502', 'down'],
  ['502 Service permanently unavailable', 'down'],
  ['502 Access denied', 'down'],
  ['502 Your IP is blocked', 'down'],
  ['502 too many failed logins, IP banned', 'down'],
]

// The greeting text after the code, which must never reach the output.
const greetingText = (line) => line.slice(4)

for (const [greeting, cls] of GREETINGS_502) {
  test(`a "${greeting}" greeting in each try is ${cls}; the stub gets exactly QUIT, and the greeting text is never printed`, async () => {
    const { port, record } = await startStub(JSON.stringify([greeting]))
    const r = await runProbe([`localhost:${port}`])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stderr, '')
    assert.match(r.stdout.trim(), new RegExp(`^localhost ${port} ${cls} \\d+$`))
    const text = greetingText(greeting)
    if (text) assert.ok(!(r.stdout + r.stderr).toLowerCase().includes(text.toLowerCase()), 'the greeting text is printed')
    const recs = await records(record, 3)
    assert.equal(recs.length, 3, 'the probe makes 3 tries')
    for (const rec of recs) assert.equal(rec.got, 'QUIT\r\n')
  })
}

test('a timeout and two plain 502 greetings are down, not flaky', async () => {
  const { port } = await startStub(JSON.stringify(['silent', '502', '502']))
  const out = harness([`localhost:${port}`], 30, 0.5)
  assert.equal(out.results[0][2], 'down')
})

// Only the first line of a 502 decides busy or down, the code may end with a
// hyphen, case does not matter, and non-ASCII text neither breaks the probe
// nor reaches the output. A 400 stays busy whatever its text says.
const GREETINGS_EDGE = [
  ['502 Access denied\r\nToo many connections', 'down', ['access denied', 'too many connections']],
  ['502-Too many connections', 'busy', ['too many connections']],
  ['502 TOO MANY CONNECTIONS', 'busy', ['too many connections']],
  ['502 Connections exceeded', 'busy', ['connections exceeded']],
  ['502 Too many connections from your IP', 'busy', ['from your ip']],
  ['502 Maximum simultaneous connections reached', 'busy', ['simultaneous']],
  ['502 ⚠ too many connections', 'busy', ['too many connections']],
  ['502 Zu viele Verbindungen für Ihr Konto', 'down', ['verbindungen', 'für']],
  ['400 Your IP is blocked', 'busy', ['blocked']],
]

for (const [greeting, cls, secrets] of GREETINGS_EDGE) {
  test(`a ${JSON.stringify(greeting)} greeting in each try is ${cls}, and no part of its text is printed`, async () => {
    const { port, record } = await startStub(JSON.stringify([greeting]))
    const r = await runProbe([`localhost:${port}`])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stderr, '')
    assert.match(r.stdout.trim(), new RegExp(`^localhost ${port} ${cls} \\d+$`))
    for (const s of secrets) assert.ok(!r.stdout.toLowerCase().includes(s), `the greeting text "${s}" is printed`)
    const recs = await records(record, 3)
    assert.equal(recs.length, 3, 'the probe makes 3 tries')
    for (const rec of recs) assert.equal(rec.got, 'QUIT\r\n')
  })
}

// Mixes over real stubs: the class comes from the signal of each try, so a
// 400 and a limit 502 agree (busy), and a plain 502 disagrees with both.
const MIXES = [
  [['400', '502 Too many connections', '400'], 'busy'],
  [['200', '201', '200'], 'up'],
  [['400', '502', '400'], 'flaky'],
  [['502 Too many connections', '502', '502'], 'flaky'],
  [['502', '200', '502'], 'flaky'],
  [['502', '502', 'silent'], 'down'],
]

for (const [lines, cls] of MIXES) {
  test(`greetings ${JSON.stringify(lines)} over the 3 tries are ${cls}`, async () => {
    const { port } = await startStub(JSON.stringify(lines))
    const out = harness([`localhost:${port}`], 30, 0.5)
    assert.equal(out.results[0][2], cls)
    // A class that rests on at least one greeting has a median time.
    assert.equal(typeof out.results[0][3], 'number')
  })
}

// classify() and signal() on their own, over every pair of try signals, so
// the set rule is pinned without stub timing.
const CLASSIFY = String.raw`
import importlib.util, itertools, json, sys
spec = importlib.util.spec_from_file_location("probe", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
tries = {
    "fail": ("fail", None, None, None),
    "other": ("other", None, None, None),
    "200": ("greeting", 200, 1.0, False),
    "201": ("greeting", 201, 1.0, False),
    "400": ("greeting", 400, 1.0, False),
    "502limit": ("greeting", 502, 1.0, True),
    "502": ("greeting", 502, 1.0, False),
    "480": ("greeting", 480, 1.0, False),
    "480limit": ("greeting", 480, 1.0, True),
}
out = {"signal": {k: mod.signal(v) for k, v in tries.items()}, "pairs": {}, "short": {}}
for a, b in itertools.product(tries, repeat=2):
    out["pairs"][a + "," + b] = mod.classify([tries[a], tries[b], tries[b]])
for k, v in tries.items():
    out["short"][k] = mod.classify([v] * (mod.TRIES - 1))
print(json.dumps(out))
`

test('classify: three tries with one signal take that signal, any two signals are flaky, and fewer than 3 tries are flaky', () => {
  const script = join(dir, 'classify.py')
  writeFileSync(script, CLASSIFY)
  const r = spawnSync('python3', ['-I', '-B', script, probeFile], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.signal, {
    fail: 'down', other: 'flaky', 200: 'up', 201: 'up', 400: 'busy',
    '502limit': 'busy', 502: 'down', 480: 'flaky', '480limit': 'flaky',
  })
  for (const [pair, cls] of Object.entries(out.pairs)) {
    const [a, b] = pair.split(',').map((k) => out.signal[k])
    assert.equal(cls, a === b ? a : 'flaky', `classify of ${pair}`)
  }
  for (const [k, cls] of Object.entries(out.short)) assert.equal(cls, 'flaky', `2 tries of ${k}`)
})

// PROPOSED CONTRACT: the skill says a 502 "that names a connection limit" is
// busy. These greetings name one in words that LIMIT_RE does not take, so the
// probe classes them down (a blocked exit). Whether to widen the pattern is a
// design call for the maker.
for (const greeting of [
  '502 Too many concurrent user connections',
  '502 Maximum simultaneous connections',
  '502 Too many  connections',
  '502 Connection count exceeded',
]) {
  test(`PROPOSED CONTRACT: a ${JSON.stringify(greeting)} greeting names a connection limit, so it is busy`, { todo: true }, async () => {
    const { port } = await startStub(JSON.stringify([greeting]))
    const r = await runProbe([`localhost:${port}`])
    assert.match(r.stdout.trim(), new RegExp(`^localhost ${port} busy \\d+$`))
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

test('the total limit is 30 s for each endpoint by default, and an endpoint that it cuts off is unprobed', async () => {
  const { port } = await startStub('hang')
  // 3 tries of 0.5 s fit in the 1.7 s limit. The second endpoint gets only the
  // 0.2 s that is left, so the limit, not the endpoint, ends its first try.
  const out = harness([`localhost:${port}`, `localhost:${port}`], 1.7, 0.5)
  assert.deepEqual(out.limits, [30, 150, 300])
  assert.equal(out.default_total, null, 'probe() takes the limit from the endpoint count when no limit is given')
  assert.equal(out.TRIES, 3)
  assert.equal(out.TRY_TIMEOUT_S, 10)
  assert.equal(out.MAX_ENDPOINTS, 10)
  assert.deepEqual(out.results, [['localhost', port, 'down', null], ['localhost', port, 'unprobed', null]])
  assert.ok(out.elapsed < 1.7 + 0.5, `the run took ${out.elapsed} s, past the total limit`)
  const up = await startStub('200')
  const none = harness([`localhost:${up.port}`], 0, 0.5)
  assert.deepEqual(none.results, [['localhost', up.port, 'unprobed', null]])
})

// The scale model of a blocked exit: tries of 0.1 s, and 0.3 s of total limit
// for each endpoint, as 10 s and 30 s in a real run. Each try overruns its
// timeout by a few ms; the limit must not take that from the last endpoint.
for (const mode of ['silent', 'hang']) {
  test(`a blocked exit gives every endpoint down: 5 ${mode} endpoints, at the default limit for 5`, async () => {
    const ports = []
    for (let i = 0; i < 5; i++) ports.push((await startStub(mode)).port)
    for (let run = 0; run < 3; run++) {
      const out = harness(ports.map((p) => `localhost:${p}`), 0.3 * 5, 0.1)
      assert.deepEqual(out.results.map((r) => r[2]), ['down', 'down', 'down', 'down', 'down'], `run ${run}`)
    }
  })
}

test('a blocked exit gives every endpoint down at the 10-endpoint maximum', async () => {
  const ports = []
  for (let i = 0; i < 10; i++) ports.push((await startStub('hang')).port)
  const out = harness(ports.map((p) => `localhost:${p}`), 0.3 * 10, 0.1)
  assert.deepEqual(out.results.map((r) => r[2]), Array(10).fill('down'))
  assert.ok(out.elapsed < 0.3 * 10 + 1, `the run took ${out.elapsed.toFixed(2)} s`)
})

test('11 endpoints exit 2 with no output, and the usage text gives the maximum; 10 endpoints run', async () => {
  const refused = freePort()
  const r = await runProbe(Array(11).fill(`localhost:${refused}`))
  assert.equal(r.status, 2)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /1 to 10 endpoints/)
  const ok = await runProbe(Array(10).fill(`localhost:${refused}`))
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(ok.stdout.trim().split('\n').length, 10)
})

// A try that the limit leaves short but that fails at once (a refused port)
// was not cut short: it counts.
test('a refused port in a try that the limit shortened still counts, so it is down', async () => {
  const { port } = await startStub('hang')
  const refused = freePort()
  const out = harness([`localhost:${port}`, `localhost:${refused}`], 0.35, 0.1)
  assert.deepEqual(out.results.map((r) => r[2]), ['down', 'down'])
})

test('bad arguments exit 2 with no output (cannot evaluate)', async () => {
  for (const args of [[], ['localhost'], ['localhost:0'], ['localhost:70000'], ['bad host:563'], ['-x:563']]) {
    const r = await runProbe(args)
    assert.equal(r.status, 2, `args ${JSON.stringify(args)}`)
    assert.equal(r.stdout, '')
  }
})

// --- Added by the tester: endpoint lists, partial reads, and outcomes that are
// not a greeting. A pass proves the CLI keeps argument order and prints nothing
// else, that a greeting split over many TLS records is still read, and that a
// try with no greeting never gets a QUIT and never leaks the server's text.

test('several endpoints give one line each, in argument order, with an empty stderr', async () => {
  const up = await startStub('200')
  const busy = await startStub('400')
  const refused = freePort()
  const r = await runProbe([`localhost:${up.port}`, `localhost:${refused}`, 'no-such-host.invalid:563', `localhost:${busy.port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stderr, '')
  const lines = r.stdout.trim().split('\n')
  assert.equal(lines.length, 4)
  assert.deepEqual(lines.map((l) => l.split(' ').slice(0, 3).join(' ')), [
    `localhost ${up.port} up`, `localhost ${refused} down`, 'no-such-host.invalid 563 down', `localhost ${busy.port} busy`,
  ])
})

test('an endpoint listed twice is probed twice, and gets two lines', async () => {
  const { port, record } = await startStub('200')
  const r = await runProbe([`localhost:${port}`, `localhost:${port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.stdout.trim().split('\n').map((l) => l.split(' ')[2]), ['up', 'up'])
  assert.equal((await records(record, 6)).length, 6)
})

test('a greeting that arrives one byte at a time is read whole, and is up', async () => {
  const { port, record } = await startStub('drip')
  const r = await runProbe([`localhost:${port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout.trim(), new RegExp(`^localhost ${port} up \\d+$`))
  for (const rec of await records(record, 3)) assert.equal(rec.got, 'QUIT\r\n')
})

test('the median time is a whole number of ms', async () => {
  const { port } = await startStub('200')
  const r = await runProbe([`localhost:${port}`])
  const ms = Number(r.stdout.trim().split(' ')[3])
  assert.ok(Number.isInteger(ms) && ms >= 0 && ms < 10000, `median ${ms}`)
})

for (const [mode, what] of [['close', 'a server that closes after TLS'], ['junk', 'a server whose first line is not a greeting']]) {
  test(`${what}: no QUIT is sent, and no server text or error text is printed`, async () => {
    const { port, record } = await startStub(mode)
    const r = await runProbe([`localhost:${port}`])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stderr, '')
    assert.match(r.stdout.trim(), new RegExp(`^localhost ${port} (down|flaky) -$`))
    assert.doesNotMatch(r.stdout, /stub-greeting-marker|hello/)
    for (const rec of await records(record, 3)) assert.equal(rec.got, '')
  })
}

test('a plain-text port (no TLS) never gets QUIT in clear text, and its greeting is never printed', async () => {
  const { port, record } = await startStub('plain')
  const r = await runProbe([`localhost:${port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stderr, '')
  assert.match(r.stdout.trim(), new RegExp(`^localhost ${port} (down|flaky) -$`), 'a 200 greeting without TLS is not up')
  assert.doesNotMatch(r.stdout, /stub-greeting-marker/)
  for (const rec of await records(record, 3)) assert.doesNotMatch(rec.got, /QUIT/)
})

test('a 4xx or 5xx greeting outside 400 and 502 still gets exactly QUIT, and is never up or busy', async () => {
  const { port, record } = await startStub('480')
  const r = await runProbe([`localhost:${port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.notEqual(r.stdout.trim().split(' ')[2], 'up')
  assert.notEqual(r.stdout.trim().split(' ')[2], 'busy')
  for (const rec of await records(record, 3)) assert.equal(rec.got, 'QUIT\r\n')
})

test('a mix of a greeting and a failed try is flaky, with the median of the greeting tries', async () => {
  // The first connection gets a 200; the rest get a line that is not a greeting.
  const { port } = await startStub('200,junk')
  const r = await runProbe([`localhost:${port}`])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout.trim(), new RegExp(`^localhost ${port} flaky \\d+$`))
})

// Was a defect proof: str.isdigit() accepts digits that int() refuses. The
// port must be 1 to 5 ASCII digits, so other digits are bad arguments (exit 2).
test('a port made of a Unicode digit that int() refuses exits 2 with no output, not a traceback', async () => {
  for (const port of ['²', '١٢٣']) {
    const r = await runProbe([`localhost:${port}`])
    assert.equal(r.stdout, '')
    assert.doesNotMatch(r.stderr, /Traceback/)
    assert.equal(r.status, 2, `port ${port}`)
  }
})

// Was a defect proof: socket.create_connection gave each resolved address the
// whole per-try timeout. Each address now gets an equal share of what is left
// of the try, and no try runs past the total deadline.
test('the total limit holds when a name resolves to several addresses that never answer', () => {
  const out = resolver({ addrs: ['hole', 'hole', 'hole'], total: 1.5, per_try: 1 })
  assert.ok(out.elapsed < 1.5 + 1, `the run took ${out.elapsed.toFixed(2)} s, past the 1.5 s total limit plus one try`)
})

// Was a defect proof: the name lookup ran outside every time limit. It now
// runs in a daemon thread, joined with the time left in the try.
test('the total limit holds when the name lookup is slow', () => {
  const out = resolver({ addrs: ['hole'], dns_delay: 3, total: 1, per_try: 0.5 })
  assert.ok(out.elapsed < 1 + 0.5, `the run took ${out.elapsed.toFixed(2)} s, past the 1 s total limit plus one try`)
})

// Was a proposed contract: an address that drops the SYN used up the whole
// try, so the next address, which answers, got 1 ms for TLS.
test('an endpoint whose first address never answers and whose second address greets is not down', async () => {
  const { port } = await startStub('200')
  const out = resolver({ addrs: ['hole', port], total: 30, per_try: 1 })
  assert.notEqual(out.results[0][2], 'down')
})

// "flaky: any other mix." Three identical results that are not a greeting (a
// plain-text port, a server that closes, a steady 480) are not a mix, but the
// probe classes them flaky, and "The decision" then treats the live endpoint
// as a service failure, not as an endpoint that is wrong or refused.
for (const mode of ['plain', 'close', '480']) {
  test(`PROPOSED CONTRACT: the same non-greeting outcome in each try (${mode}) is not flaky`, { todo: true }, async () => {
    const { port } = await startStub(mode)
    const r = await runProbe([`localhost:${port}`])
    assert.notEqual(r.stdout.trim().split(' ')[2], 'flaky')
  })
}

test('a slow lookup with time left in the total limit is a failed try, so the endpoint is down, not unprobed', () => {
  const out = resolver({ addrs: ['hole'], dns_delay: 3, total: 30, per_try: 0.3 })
  assert.deepEqual(out.results, [['localhost', 1, 'down', null]])
  assert.ok(out.elapsed < 3 * 0.3 + 0.5, `the run took ${out.elapsed.toFixed(2)} s; each lookup must stop at the try limit`)
})

test('a slow lookup that the total limit cuts off is unprobed', () => {
  const out = resolver({ addrs: ['hole'], dns_delay: 3, total: 0.4, per_try: 1 })
  assert.deepEqual(out.results, [['localhost', 1, 'unprobed', null]])
})

// The resolver lists IPv6 first; the probe must try IPv4 first. Only the order
// is read here: these addresses are never connected to.
const ORDER = String.raw`
import importlib.util, json, socket, sys
path = sys.argv[1]
real = socket.getaddrinfo
def fake(host, port, *rest, **kw):
    return [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("v6-a", port, 0, 0)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("v4-a", port)),
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("v6-b", port, 0, 0)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("v4-b", port))]
socket.getaddrinfo = fake
m = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(m)
m.loader.exec_module(mod)
print(json.dumps([a[4][0] for a in mod.resolve("example.invalid", 563, 5)]))
`

test('the probe tries the IPv4 addresses first, in resolver order within each family', () => {
  writeFileSync(join(dir, 'order.py'), ORDER)
  const r = spawnSync('python3', ['-I', '-B', join(dir, 'order.py'), probeFile], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout), ['v4-a', 'v4-b', 'v6-a', 'v6-b'])
})

// A connect that the network refuses with no route is the blocked-exit signal,
// so it is a failed try. Any other local error stays "other" (the control).
const UNREACH = String.raw`
import errno, importlib.util, json, os, socket, ssl, sys
path, ca, name = sys.argv[1:4]
code = getattr(errno, name)
def fake_connect(self, address):
    raise OSError(code, os.strerror(code))
socket.socket.connect = fake_connect
m = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(m)
m.loader.exec_module(mod)
ctx = ssl.create_default_context(cafile=ca)
out = mod.probe([("localhost", 563)], total_limit=30, try_timeout=1, context=ctx)
print(json.dumps([[h, p, c, ms] for h, p, c, ms in out]))
`

for (const [name, cls] of [['ENETUNREACH', 'down'], ['EHOSTUNREACH', 'down'], ['EACCES', 'flaky']]) {
  test(`a connect that fails with ${name} gives ${cls}`, () => {
    writeFileSync(join(dir, 'unreach.py'), UNREACH)
    const r = spawnSync('python3', ['-I', '-B', join(dir, 'unreach.py'), probeFile, join(dir, 'ca.pem'), name], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), [['localhost', 563, cls, null]])
  })
}

test('each line is printed as soon as its endpoint is done, so a run that is cut short keeps it', async () => {
  const up = await startStub('200')
  const hang = await startStub('hang')
  const child = spawn('python3', ['-I', '-', `localhost:${up.port}`, `localhost:${hang.port}`], {
    env: { ...process.env, SSL_CERT_FILE: join(dir, 'ca.pem') }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  child.stdin.end(readFileSync(probeFile))
  // The hanging endpoint takes 3 tries of 10 s. Kill the probe after the first line.
  const first = await new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error(`no line within 10 s; stdout so far: ${out}`)), 10000)
    child.stdout.on('data', (d) => {
      out += d
      if (out.includes('\n')) { clearTimeout(timer); resolve(out) }
    })
  })
  child.kill('SIGKILL')
  assert.match(first, new RegExp(`^localhost ${up.port} up \\d+\\n$`))
})

// --- Added by the tester, round 2: the time limits seen from outside the
// probe, the one-line-per-endpoint output, and an address list whose IPv6
// part cannot be used. A pass proves that a hung lookup does not keep the
// process alive, that a cut-short last try is unprobed, and that an
// unreachable IPv6 route after a silent IPv4 address still reads as down.

test('a lookup that hangs does not keep the process alive after the run', () => {
  // Each lookup waits 20 s. The total limit is 1 s, so the run must end, and
  // the process must exit, long before the first lookup returns.
  const start = Date.now()
  const r = spawnSync('python3', ['-I', '-B', join(dir, 'resolver.py'), probeFile, join(dir, 'ca.pem'),
    JSON.stringify({ addrs: ['hole'], dns_delay: 20, total: 1, per_try: 0.5 })], { encoding: 'utf8', timeout: 15000 })
  const wall = (Date.now() - start) / 1000
  assert.equal(r.status, 0, r.stderr || `killed after ${wall} s`)
  assert.deepEqual(JSON.parse(r.stdout).results, [['localhost', 1, 'unprobed', null]])
  assert.ok(wall < 5, `the process exited after ${wall.toFixed(2)} s; a lookup thread held it open`)
})

test('a third try that the total limit cuts short makes the endpoint unprobed, not down', async () => {
  // Two tries of 0.5 s fit in the 1.2 s limit. The third gets only what is
  // left, so the limit, not the endpoint, ends it.
  const { port } = await startStub('hang')
  const out = harness([`localhost:${port}`], 1.2, 0.5)
  assert.deepEqual(out.results, [['localhost', port, 'unprobed', null]])
})

// Defect proof: the docstring promises one line per endpoint. HOST_RE ends in
// `$`, which also matches before a final newline, so a host that ends in "\n"
// passes the check, and its line splits in two.
test('each endpoint gives exactly one output line, even when its host ends in a newline', async () => {
  const refused = freePort()
  const r = await runProbe([`localhost\n:${refused}`])
  if (r.status === 2) {
    assert.equal(r.stdout, '')
  } else {
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.split('\n').filter(Boolean).length, 1, `1 endpoint gave ${JSON.stringify(r.stdout)}`)
  }
})

// The resolver gives an IPv4 address that drops the SYN, then an IPv6 address
// whose connect fails at once with the named error. The IPv4 timeout is the
// signal; the IPv6 error comes last and is the one that connect() raises.
const V6 = String.raw`
import errno, importlib.util, json, os, socket, ssl, sys, time
path, ca, name = sys.argv[1:4]
code = getattr(errno, name)
s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(0); hp = s.getsockname()[1]
hold = []
for _ in range(3):
    c = socket.socket(); c.setblocking(False)
    try:
        c.connect(("127.0.0.1", hp))
    except BlockingIOError:
        pass
    hold.append(c)
time.sleep(0.2)
def fake_gai(host, port, *rest, **kw):
    return [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("2001:db8::1", port, 0, 0)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", hp))]
socket.getaddrinfo = fake_gai
real_connect = socket.socket.connect
def fake_connect(self, address):
    if self.family == socket.AF_INET6:
        raise OSError(code, os.strerror(code))
    return real_connect(self, address)
socket.socket.connect = fake_connect
m = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(m)
m.loader.exec_module(mod)
ctx = ssl.create_default_context(cafile=ca)
out = mod.probe([("news.example", 563)], total_limit=30, try_timeout=0.6, context=ctx)
print(json.dumps([[h, p, c, ms] for h, p, c, ms in out]))
`

function v6(name) {
  writeFileSync(join(dir, 'v6.py'), V6)
  const r = spawnSync('python3', ['-I', '-B', join(dir, 'v6.py'), probeFile, join(dir, 'ca.pem'), name], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)[0][2]
}

test('a silent IPv4 address and an IPv6 address with no route (ENETUNREACH) give down', () => {
  assert.equal(v6('ENETUNREACH'), 'down')
})

// Was a proposed contract: connect() raised the last error, so the IPv6 error
// hid the IPv4 timeout. A fail-class error on any address now wins.
for (const name of ['EADDRNOTAVAIL', 'EAFNOSUPPORT']) {
  test(`a silent IPv4 address and an IPv6 address that fails with ${name} give down, not flaky`, () => {
    assert.equal(v6(name), 'down')
  })
}

// The probe makes its sockets inside the try of each address. The first socket
// cannot be made (the named error); the next address greets. The loop must go
// on. With only an unusable address, the error is "other", so the endpoint is
// not down (the same as before for a lone unusable family).
const MAKE = String.raw`
import errno, importlib.util, json, os, socket, ssl, sys
path, ca, port, mode = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
real_socket = socket.socket
calls = {"n": 0}
def make(*a, **k):
    calls["n"] += 1
    if mode == "all" or calls["n"] % 2 == 1:
        raise OSError(errno.EAFNOSUPPORT, os.strerror(errno.EAFNOSUPPORT))
    return real_socket(*a, **k)
def fake_gai(host, p, *rest, **kw):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("localhost", port))] * 2
socket.getaddrinfo = fake_gai
m = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(m)
m.loader.exec_module(mod)
mod.socket.socket = make
ctx = ssl.create_default_context(cafile=ca)
out = mod.probe([("localhost", port)], total_limit=30, try_timeout=2, context=ctx)
print(json.dumps([c for _, _, c, _ in out]))
`

test('a socket that cannot be made is one failed address: the loop goes on to the next address', async () => {
  const { port } = await startStub('200')
  writeFileSync(join(dir, 'make.py'), MAKE)
  for (const [mode, want] of [['first', 'up'], ['all', 'flaky']]) {
    const r = spawnSync('python3', ['-I', '-B', join(dir, 'make.py'), probeFile, join(dir, 'ca.pem'), String(port), mode], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), [want], mode)
  }
})

// Adversarial pins: ways that a reachable endpoint could come out down.
test('with several silent addresses before one that greets, each address gets a share, and the endpoint is up', async () => {
  // 3 silent addresses of 4 get 0.25 s each of a 1 s try; TLS and the greeting
  // fit in what is left.
  const { port } = await startStub('200')
  const out = resolver({ addrs: ['hole', 'hole', 'hole', port], total: 30, per_try: 1 })
  assert.equal(out.results[0][2], 'up')
})

test('with 9 silent addresses before the one that greets, the last address still gets its share, and the endpoint is up', async () => {
  // The bound: the last address gets the try divided by the address count
  // (0.2 s here, 1 s in a real 10-address run) for the connect, TLS, and the greeting.
  const { port } = await startStub('200')
  const out = resolver({ addrs: [...Array(9).fill('hole'), port], total: 30, per_try: 2 })
  assert.equal(out.results[0][2], 'up')
})

// A lookup that hangs for one host must not take time from the next endpoint.
const SLOWHOST = String.raw`
import importlib.util, json, socket, ssl, sys, time
path, ca, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
real = socket.getaddrinfo
def fake_gai(host, p, *rest, **kw):
    if host == "slow":
        time.sleep(20)
    return real("localhost", p, *rest, **kw)
socket.getaddrinfo = fake_gai
m = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(m)
m.loader.exec_module(mod)
start = time.monotonic()
out = mod.probe([("slow", port), ("localhost", port)], total_limit=30, try_timeout=0.3, context=ssl.create_default_context(cafile=ca))
print(json.dumps({"classes": [c for _, _, c, _ in out], "elapsed": time.monotonic() - start}))
`

test('a hung lookup of one host leaves the lookups of the next endpoint free, so it is up', async () => {
  const { port } = await startStub('200')
  writeFileSync(join(dir, 'slowhost.py'), SLOWHOST)
  const r = spawnSync('python3', ['-I', '-B', join(dir, 'slowhost.py'), probeFile, join(dir, 'ca.pem'), String(port)], { encoding: 'utf8', timeout: 15000 })
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.classes, ['down', 'up'])
  assert.ok(out.elapsed < 0.3 * 3 + 1, `the run took ${out.elapsed.toFixed(2)} s`)
})

// The TLS handshake has one deadline for the whole handshake, not one for each
// read: a server that sends its handshake one byte at a time still ends each try
// at its limit. The proxy drips the bytes of a greeting stub.
const DRIP = String.raw`
import importlib.util, json, socket, ssl, sys, threading, time
path, ca, sp = sys.argv[1], sys.argv[2], int(sys.argv[3])
px = socket.create_server(("localhost", 0)); pp = px.getsockname()[1]
def pipe(a, b, gap):
    try:
        while True:
            d = a.recv(4096)
            if not d:
                break
            for i in range(len(d)):
                b.sendall(d[i:i + 1] if gap else d[i:])
                if not gap:
                    break
                time.sleep(gap)
    except OSError:
        pass
def serve():
    while True:
        c, _ = px.accept()
        u = socket.create_connection(("localhost", sp))
        threading.Thread(target=pipe, args=(c, u, 0), daemon=True).start()
        threading.Thread(target=pipe, args=(u, c, 0.02), daemon=True).start()
threading.Thread(target=serve, daemon=True).start()
m = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(m)
m.loader.exec_module(mod)
start = time.monotonic()
out = mod.probe([("localhost", pp)], total_limit=30, try_timeout=0.5, context=ssl.create_default_context(cafile=ca))
print(json.dumps({"classes": [c for _, _, c, _ in out], "elapsed": time.monotonic() - start}))
`

test('a TLS handshake sent one byte at a time ends each try at its limit', async () => {
  const { port } = await startStub('200')
  writeFileSync(join(dir, 'drip.py'), DRIP)
  const r = spawnSync('python3', ['-I', '-B', join(dir, 'drip.py'), probeFile, join(dir, 'ca.pem'), String(port)], { encoding: 'utf8', timeout: 30000 })
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.classes, ['down'])
  assert.ok(out.elapsed < 0.5 * 3 + 0.5, `3 tries of 0.5 s took ${out.elapsed.toFixed(2)} s`)
})

test('a slow lookup that finishes inside the try leaves time to connect, and the endpoint is up', async () => {
  const { port } = await startStub('200')
  const out = resolver({ addrs: [port], dns_delay: 0.3, total: 30, per_try: 1 })
  assert.equal(out.results[0][2], 'up')
})

test('the probe runs leave no __pycache__ folder in the skill folder', () => {
  assert.ok(!existsSync(new URL('../../dot_claude/skills/audit-media/__pycache__', import.meta.url)))
})

// --- Added by the tester, round 3: the blocked-exit budget as a design
// invariant, not a timing sample. A pass proves that with the default limit
// probe() gives every endpoint 3 tries of the full try timeout, whatever each
// try costs (an overrun included), so no endpoint can be unprobed by the
// probe's own limit; that main() wires that default (a scale model with the
// try timeout cut to 0.1 s in the source) and prints down for 10 silent
// endpoints; and that a fail-class address error wins over another error in
// either order. Only try_once and the clock are replaced in the budget case.

const BUDGET = String.raw`
import importlib.util, json, random, sys, types
path = sys.argv[1]
m = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(m)
m.loader.exec_module(mod)
T = mod.TRY_TIMEOUT_S
clock = {"t": 1000.0}
mod.time = types.SimpleNamespace(monotonic=lambda: clock["t"])
rng = random.Random(119)
# What one try can cost: nothing, a hair, the whole budget, an overrun.
draws = [lambda: 0.0, lambda: 1e-9, lambda: T - 1e-9, lambda: T, lambda: T + 1e-9,
         lambda: T + rng.uniform(0, 5), lambda: rng.uniform(0, T)]
bad = []
runs = 0
for n in range(1, mod.MAX_ENDPOINTS + 1):
    for seed in range(200):
        runs += 1
        calls = []
        def fake_try(host, port, budget, deadline, context):
            calls.append((budget, deadline - clock["t"]))
            clock["t"] += rng.choice(draws)()
            return ("fail", None, None)
        mod.try_once = fake_try
        eps = [("h%d.example" % i, 563) for i in range(n)]
        out = mod.probe(eps, context=object())
        classes = [c for _, _, c, _ in out]
        if classes != ["down"] * n or len(calls) != mod.TRIES * n \
                or any(b != T or abs(d - T) > 1e-6 for b, d in calls):
            bad.append({"n": n, "seed": seed, "classes": classes, "tries": len(calls),
                        "budgets": sorted({b for b, _ in calls})})
print(json.dumps({"runs": runs, "bad": bad[:3], "bad_count": len(bad)}))
`

test('with the default limit, every try of every endpoint gets the full try timeout, whatever earlier tries cost, so a blocked exit is all down', () => {
  writeFileSync(join(dir, 'budget.py'), BUDGET)
  const r = spawnSync('python3', ['-I', '-B', join(dir, 'budget.py'), probeFile], { encoding: 'utf8', timeout: 60000 })
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.runs, 2000)
  assert.deepEqual(out.bad, [], `${out.bad_count} of ${out.runs} runs cut a try short or left an endpoint unprobed`)
})

test('main() with no limit argument, at a 0.1 s try timeout: 10 silent endpoints all print down', async () => {
  const src = readFileSync(probeFile, 'utf8')
  const hits = src.match(/^TRY_TIMEOUT_S = 10\.0$/gm) ?? []
  assert.equal(hits.length, 1, 'the scale model needs exactly one TRY_TIMEOUT_S = 10.0 line')
  const scaled = join(dir, 'probe-scaled.py')
  writeFileSync(scaled, src.replace(/^TRY_TIMEOUT_S = 10\.0$/m, 'TRY_TIMEOUT_S = 0.1'))
  const ports = []
  for (let i = 0; i < 10; i++) ports.push((await startStub('hang')).port)
  for (let run = 0; run < 3; run++) {
    const start = Date.now()
    const r = await new Promise((resolve) => {
      const child = spawn('python3', ['-I', '-', ...ports.map((p) => `localhost:${p}`)], {
        env: { ...process.env, SSL_CERT_FILE: join(dir, 'ca.pem') }, stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => { stdout += d })
      child.stderr.on('data', (d) => { stderr += d })
      child.on('close', (status) => resolve({ status, stdout, stderr }))
      child.stdin.end(readFileSync(scaled))
    })
    const wall = (Date.now() - start) / 1000
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stderr, '')
    assert.deepEqual(r.stdout.trim().split('\n'), ports.map((p) => `localhost ${p} down -`), `run ${run}`)
    assert.ok(wall < 0.1 * 3 * 10 + 2, `run ${run} took ${wall.toFixed(2)} s`)
  }
})

// Two IPv4 addresses whose connects fail at once with the named errors, in
// order. A fail-class error (refused, no route) on either address makes the
// try a fail; two other errors stay "other".
const ORDERED = String.raw`
import errno, importlib.util, json, os, socket, sys
path, names = sys.argv[1], sys.argv[2].split(",")
codes = iter([getattr(errno, n) for n in names] * 3)
def fake_gai(host, port, *rest, **kw):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("192.0.2.%d" % i, port)) for i in (1, 2)]
socket.getaddrinfo = fake_gai
def fake_connect(self, address):
    c = next(codes)
    raise OSError(c, os.strerror(c))
socket.socket.connect = fake_connect
m = importlib.util.spec_from_file_location("probe", path)
mod = importlib.util.module_from_spec(m)
m.loader.exec_module(mod)
out = mod.probe([("news.example", 563)], context=object())
print(json.dumps([c for _, _, c, _ in out]))
`

for (const [names, cls] of [
  ['EACCES,ECONNREFUSED', 'down'], ['ECONNREFUSED,EACCES', 'down'],
  ['EADDRNOTAVAIL,EHOSTUNREACH', 'down'], ['EHOSTUNREACH,EADDRNOTAVAIL', 'down'],
  ['EACCES,EADDRNOTAVAIL', 'flaky'],
]) {
  test(`two addresses that fail with ${names.replace(',', ' then ')} give ${cls}`, () => {
    writeFileSync(join(dir, 'ordered.py'), ORDERED)
    const r = spawnSync('python3', ['-I', '-B', join(dir, 'ordered.py'), probeFile, names], { encoding: 'utf8', timeout: 30000 })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), [cls])
  })
}

// A local trust-store fault (no CA certificate loaded, as in a container with
// no CA bundle) fails every certificate check, so every endpoint reads down,
// and "The decision" then reports every listed endpoint down with the exit
// location: a local fault that looks like an outage or a blocked exit.
test('PROPOSED CONTRACT: with no CA certificate loaded, the probe cannot evaluate (exit 2), and never prints down', { todo: true }, async () => {
  const { port } = await startStub('200')
  writeFileSync(join(dir, 'empty-ca.pem'), '')
  const r = await new Promise((resolve) => {
    const child = spawn('python3', ['-I', '-', `localhost:${port}`], {
      env: { ...process.env, SSL_CERT_FILE: join(dir, 'empty-ca.pem'), SSL_CERT_DIR: join(dir, 'no-such-dir') },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.on('close', (status) => resolve({ status, stdout }))
    child.stdin.end(readFileSync(probeFile))
  })
  assert.doesNotMatch(r.stdout, / down /)
  assert.equal(r.status, 2)
})
