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
MAX_ENDPOINTS = 10
MAX_GREETING = 512

# Used with fullmatch: `$` would also match before a final newline.
HOST_RE = re.compile(r"(?=.{1,253}\Z)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*")

# A route that the network refuses is a blocked-exit signal, so it counts
# with DNS, refused, and timeout. A 502 greeting that names no connection
# limit is one too: classify() counts it as down.
UNREACHABLE = (errno.ENETUNREACH, errno.EHOSTUNREACH)

# A 502 greeting whose first line matches this is a connection limit (busy).
# Only the match leaves try_once, never the greeting text.
LIMIT_RE = re.compile(
    rb"too many (?:\w+ )?connections|connection limit|max(?:imum)?(?: number of)? connections"
    rb"|connections? (?:limit )?(?:reached|exceeded)",
    re.IGNORECASE,
)


# Float slack when a budget is compared with the try timeout.
EPSILON = 1e-6
# Python rounds socket and lock timeouts up, so a try that runs into its
# budget ends at or after it. This covers clock rounding only.
CUT_SLACK_S = 0.001


def total_limit_for(count):
    # Each endpoint gets its 3 full tries, so a blocked exit gives all down.
    return TRIES * TRY_TIMEOUT_S * count


def is_fail(e):
    """A fail-class connect error: timeout, refused, or no route."""
    if isinstance(e, (socket.timeout, TimeoutError, ConnectionRefusedError)):
        return True
    return isinstance(e, OSError) and e.errno in UNREACHABLE


def parse_endpoint(arg):
    host, sep, port = arg.rpartition(":")
    # ASCII digits only: str.isdigit() also takes digits that int() refuses.
    if not sep or not HOST_RE.fullmatch(host) or not re.fullmatch(r"[0-9]{1,5}", port):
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
    fail = None
    other = None
    for i, (family, kind, proto, _, sockaddr) in enumerate(addrs):
        left = end - time.monotonic()
        if left <= 0:
            fail = fail or socket.timeout("no address answered in time")
            break
        sock = None
        try:
            # Inside the try: a family that the container cannot use is one
            # failed address, not the end of the list.
            sock = socket.socket(family, kind, proto)
            sock.settimeout(left / (len(addrs) - i))
            sock.connect(sockaddr)
            return sock
        except OSError as e:
            if sock is not None:
                sock.close()
            # A fail-class error on any address wins over another error, so
            # an unusable IPv6 route never hides a blocked IPv4 exit.
            if is_fail(e):
                fail = fail or e
            else:
                other = e
    if fail is not None:
        raise fail
    raise other if other is not None else socket.timeout("no address answered in time")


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
    """One try: ("greeting", code, ms, limit), or ("fail"|"other", None, None, None).

    limit is True only for a 502 greeting whose first line names a connection limit.
    """
    start = time.monotonic()
    # deadline: the end of the budget that probe() gave this try. The try
    # never runs past it.
    end = min(start + budget, deadline)
    try:
        addrs = resolve(host, port, end - start)
        if addrs is None:
            # probe() decides if the total limit cut this try short.
            return "fail", None, None, None
        if not addrs:
            return "other", None, None, None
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
                    return "other", None, None, None
                code = int(m.group(1))
                limit = code == 502 and LIMIT_RE.search(data.split(b"\n", 1)[0][3:]) is not None
                try:
                    conn.sendall(b"QUIT\r\n")
                except OSError:
                    pass
                return "greeting", code, ms, limit
    except ssl.SSLCertVerificationError:
        return "fail", None, None, None
    except (socket.gaierror, ConnectionRefusedError, socket.timeout, TimeoutError):
        return "fail", None, None, None
    except OSError as e:
        if e.errno in UNREACHABLE:
            return "fail", None, None, None
        return "other", None, None, None
    except ValueError:
        return "other", None, None, None


def signal(result):
    """The class that one try points to."""
    kind, code = result[0], result[1]
    if kind == "fail":
        return "down"
    if kind != "greeting":
        return "flaky"
    if code in (200, 201):
        return "up"
    if code == 400 or (code == 502 and result[3]):
        return "busy"
    if code == 502:
        return "down"
    return "flaky"


def classify(results):
    # A fail and a 502 that names no limit are the same signal, so a mix of
    # them is down, not flaky.
    signals = {signal(r) for r in results}
    if len(results) == TRIES and len(signals) == 1:
        return signals.pop()
    return "flaky"


def probe(endpoints, total_limit=None, try_timeout=TRY_TIMEOUT_S, context=None, report=None):
    context = context or ssl.create_default_context()
    if total_limit is None:
        total_limit = total_limit_for(len(endpoints))
    # The total limit is a budget of try time. Each try is charged the time it
    # used, at most its own budget. So the few ms by which a timeout fires late
    # never take time from a later try, and a blocked exit gets every full try.
    left = total_limit
    out = []
    for host, port in endpoints:
        results = []
        unprobed = False
        for _ in range(TRIES):
            budget = try_timeout if left >= try_timeout - EPSILON else left
            if budget <= 0:
                unprobed = True
                break
            start = time.monotonic()
            result = try_once(host, port, budget, start + budget, context)
            elapsed = time.monotonic() - start
            left -= min(elapsed, budget)
            # A try that the total limit cut short says nothing about the endpoint.
            if result[0] != "greeting" and budget < try_timeout - EPSILON and elapsed >= budget - CUT_SLACK_S:
                unprobed = True
                break
            results.append(result)
        if unprobed:
            line = (host, port, "unprobed", None)
        else:
            times = [r[2] for r in results if r[0] == "greeting"]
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
    if not endpoints or None in endpoints or len(endpoints) > MAX_ENDPOINTS:
        print("usage: nntp_greeting_probe.py <host:port> ... (1 to %d endpoints)" % MAX_ENDPOINTS, file=sys.stderr)
        return 2
    probe(endpoints, report=print_line)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
