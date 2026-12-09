"""Read the NNTP greeting of each usenet endpoint over TLS, and never sign in.

Run inside the SABnzbd container, so that the probe goes through the tunnel:
  docker exec -i <container> python3 -I - <host:port> ... < nntp_greeting_probe.py

Each argument is one endpoint. The output is one line per endpoint:
  <host> <port> <class> <median ms, or ->
It never prints the greeting text, an address, or an error text.
Exit 2 means that the probe could not run (bad arguments): cannot evaluate.
"""

import re
import socket
import ssl
import statistics
import sys
import time

TRIES = 3
TRY_TIMEOUT_S = 10.0
TOTAL_LIMIT_S = 120.0
MAX_GREETING = 512

HOST_RE = re.compile(r"^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$")


def parse_endpoint(arg):
    host, sep, port = arg.rpartition(":")
    if not sep or not HOST_RE.match(host) or not port.isdigit():
        return None
    port = int(port)
    if not 1 <= port <= 65535:
        return None
    return host, port


def read_greeting(conn):
    data = b""
    while b"\n" not in data and len(data) < MAX_GREETING:
        chunk = conn.recv(MAX_GREETING - len(data))
        if not chunk:
            break
        data += chunk
    return data


def try_once(host, port, timeout, context):
    """One try: ("greeting", code, ms), ("fail", None, None), or ("other", None, None)."""
    start = time.monotonic()
    try:
        with socket.create_connection((host, port), timeout=timeout) as raw:
            # Each phase gets only what is left of this try's time.
            raw.settimeout(max(0.001, timeout - (time.monotonic() - start)))
            with context.wrap_socket(raw, server_hostname=host) as conn:
                conn.settimeout(max(0.001, timeout - (time.monotonic() - start)))
                data = read_greeting(conn)
                ms = (time.monotonic() - start) * 1000
                m = re.match(rb"^(\d{3})(?:[ \r\n-]|$)", data)
                if not m:
                    return "other", None, None
                try:
                    conn.sendall(b"QUIT\r\n")
                except OSError:
                    pass
                return "greeting", int(m.group(1)), ms
    except ssl.SSLCertVerificationError:
        return "fail", None, None
    except (socket.gaierror, ConnectionRefusedError, socket.timeout, TimeoutError):
        return "fail", None, None
    except (OSError, ValueError):
        return "other", None, None


def classify(results):
    codes = [code for kind, code, _ in results if kind == "greeting"]
    if len(results) == TRIES and len(codes) == TRIES and all(c in (200, 201) for c in codes):
        return "up"
    if len(results) == TRIES and len(codes) == TRIES and all(c in (400, 502) for c in codes):
        return "busy"
    if len(results) == TRIES and all(kind == "fail" for kind, _, _ in results):
        return "down"
    return "flaky"


def probe(endpoints, total_limit=TOTAL_LIMIT_S, try_timeout=TRY_TIMEOUT_S, context=None):
    context = context or ssl.create_default_context()
    deadline = time.monotonic() + total_limit
    out = []
    for host, port in endpoints:
        results = []
        unprobed = False
        for _ in range(TRIES):
            left = deadline - time.monotonic()
            if left <= 0:
                unprobed = True
                break
            result = try_once(host, port, min(try_timeout, left), context)
            # A try cut short by the total limit says nothing about the endpoint.
            if result[0] != "greeting" and time.monotonic() >= deadline:
                unprobed = True
                break
            results.append(result)
        if unprobed:
            out.append((host, port, "unprobed", None))
            continue
        times = [ms for kind, _, ms in results if kind == "greeting"]
        median = round(statistics.median(times)) if times else None
        out.append((host, port, classify(results), median))
    return out


def main(argv):
    endpoints = [parse_endpoint(a) for a in argv]
    if not endpoints or None in endpoints:
        print("usage: nntp_greeting_probe.py <host:port> ...", file=sys.stderr)
        return 2
    for host, port, cls, median in probe(endpoints):
        print(host, port, cls, "-" if median is None else median)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
