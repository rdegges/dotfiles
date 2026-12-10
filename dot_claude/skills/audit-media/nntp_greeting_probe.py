"""Read the NNTP greeting of each usenet endpoint over TLS, and never sign in.

Run inside the SABnzbd container, so that the probe goes through the tunnel:
  docker exec -i <container> python3 -I - <host:port> ... < nntp_greeting_probe.py

Each argument is one endpoint. The output is one line per endpoint, printed
as soon as that endpoint is done:
  <host> <port> <class> <median ms, or ->
It never prints the greeting text, an address, or an error text.
Exit 2 means that the probe could not run (bad arguments): cannot evaluate.
"""

import errno
import re
import socket
import ssl
import statistics
import sys
import threading
import time

TRIES = 3
TRY_TIMEOUT_S = 10.0
TOTAL_LIMIT_S = 120.0
MAX_GREETING = 512

HOST_RE = re.compile(r"^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$")

# A route that the network refuses is the blocked-exit signal, so it counts
# with DNS, refused, and timeout.
UNREACHABLE = (errno.ENETUNREACH, errno.EHOSTUNREACH)


def parse_endpoint(arg):
    host, sep, port = arg.rpartition(":")
    # ASCII digits only: str.isdigit() also takes digits that int() refuses.
    if not sep or not HOST_RE.match(host) or not re.fullmatch(r"[0-9]{1,5}", port):
        return None
    port = int(port)
    if not 1 <= port <= 65535:
        return None
    return host, port


def resolve(host, port, timeout):
    """getaddrinfo under a time limit. None means that it did not finish."""
    box = {}

    def run():
        try:
            box["addrs"] = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except OSError as e:
            box["error"] = e

    # A daemon thread: a lookup that hangs must not hold the probe open.
    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(timeout)
    if t.is_alive():
        return None
    if "error" in box:
        raise box["error"]
    # IPv4 first: the tunnel can drop IPv6, and a dropped connect uses up time.
    return sorted(box["addrs"], key=lambda a: a[0] != socket.AF_INET)


def connect(addrs, end):
    """Connect to each address in turn. Each gets an equal share of the time left."""
    last = socket.timeout("no address answered in time")
    for i, (family, kind, proto, _, sockaddr) in enumerate(addrs):
        left = end - time.monotonic()
        if left <= 0:
            break
        sock = socket.socket(family, kind, proto)
        try:
            sock.settimeout(left / (len(addrs) - i))
            sock.connect(sockaddr)
            return sock
        except OSError as e:
            sock.close()
            last = e
    raise last


def read_greeting(conn, end):
    data = b""
    while b"\n" not in data and len(data) < MAX_GREETING:
        left = end - time.monotonic()
        if left <= 0:
            raise socket.timeout("the greeting did not come in time")
        conn.settimeout(left)
        chunk = conn.recv(MAX_GREETING - len(data))
        if not chunk:
            break
        data += chunk
    return data


def try_once(host, port, budget, deadline, context):
    """One try: ("greeting", code, ms), ("fail"|"other"|"unprobed", None, None)."""
    start = time.monotonic()
    # A try never runs past the total deadline.
    end = min(start + budget, deadline)
    try:
        addrs = resolve(host, port, end - start)
        if addrs is None:
            kind = "unprobed" if time.monotonic() >= deadline else "fail"
            return kind, None, None
        if not addrs:
            return "other", None, None
        with connect(addrs, end) as raw:
            # TLS and the greeting share what is left of this try.
            left = end - time.monotonic()
            if left <= 0:
                raise socket.timeout("no time left after the connect")
            raw.settimeout(left)
            with context.wrap_socket(raw, server_hostname=host) as conn:
                data = read_greeting(conn, end)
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
    except OSError as e:
        if e.errno in UNREACHABLE:
            return "fail", None, None
        return "other", None, None
    except ValueError:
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


def probe(endpoints, total_limit=TOTAL_LIMIT_S, try_timeout=TRY_TIMEOUT_S, context=None, report=None):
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
            result = try_once(host, port, min(try_timeout, left), deadline, context)
            # A try cut short by the total limit says nothing about the endpoint.
            if result[0] == "unprobed" or (result[0] != "greeting" and time.monotonic() >= deadline):
                unprobed = True
                break
            results.append(result)
        if unprobed:
            line = (host, port, "unprobed", None)
        else:
            times = [ms for kind, _, ms in results if kind == "greeting"]
            median = round(statistics.median(times)) if times else None
            line = (host, port, classify(results), median)
        out.append(line)
        if report:
            report(line)
    return out


def print_line(line):
    host, port, cls, median = line
    # Flush each line, so that a run cut short keeps the lines it has.
    print(host, port, cls, "-" if median is None else median, flush=True)


def main(argv):
    endpoints = [parse_endpoint(a) for a in argv]
    if not endpoints or None in endpoints:
        print("usage: nntp_greeting_probe.py <host:port> ...", file=sys.stderr)
        return 2
    probe(endpoints, report=print_line)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
