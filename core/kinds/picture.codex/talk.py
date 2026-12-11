"""The conversation with the engine, and plain HTTP, with the standard library only.

The engine sends `run`, a line `in <port> <type> <bytes>` with those bytes and
a new line for each input, then `end`. The answer is `progress` lines, then an
`out` line with its bytes for each output and `done`, or `fail <reason>`.
This file is the same in every kind that uses it.
"""

import json
import sys
import urllib.error
import urllib.parse
import urllib.request


class Failed(Exception):
    """A reason the job failed, written for the person who runs the patch."""


def requests():
    """Each request of the engine, as a dict of port name to (type, bytes)."""
    stdin = sys.stdin.buffer
    while True:
        line = stdin.readline()
        if not line:
            return
        if line.strip() != b"run":
            raise SystemExit(f"unexpected line from the engine: {line!r}")
        inputs = {}
        while True:
            words = stdin.readline().split()
            if words == [b"end"]:
                break
            _, port, kind, size = words
            data = stdin.read(int(size) + 1)[:-1]
            inputs[port.decode()] = (kind.decode(), data)
        yield inputs


def say(line):
    sys.stdout.buffer.write(line.encode() + b"\n")
    sys.stdout.buffer.flush()


def progress(amount):
    say(f"progress {amount:.2f}")


def answer(outputs):
    """Send every output, as (port, type, bytes), then `done`."""
    out = sys.stdout.buffer
    for port, kind, data in outputs:
        out.write(f"out {port} {kind} {len(data)}\n".encode() + data + b"\n")
    out.write(b"done\n")
    out.flush()


def fail(reason):
    """Send `fail` with a reason on one line."""
    say("fail " + " ".join(str(reason).split())[:2000])


def text(inputs, port):
    return inputs[port][1].decode("utf-8", "replace")


def number(inputs, port):
    return float(inputs[port][1].decode())


def http(method, url, body=None, headers=None, timeout=60, what="the server"):
    """Make one request and return (status, bytes). A status of 400 or more is
    returned too, so that the caller can read the server's reason."""
    request = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as reply:
            return reply.status, reply.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except urllib.error.URLError as e:
        reason = getattr(e.reason, "strerror", None) or e.reason
        raise Failed(f"cannot reach {what} at {origin(url)}: {reason}")
    except TimeoutError:
        raise Failed(f"{what} at {origin(url)} did not answer in {timeout:g} s")
    except OSError as e:
        raise Failed(f"the connection to {what} at {origin(url)} broke: {e}")


def origin(url):
    parts = urllib.parse.urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def json_of(data, what):
    try:
        return json.loads(data)
    except ValueError:
        raise Failed(f"{what} did not answer with JSON: {data[:200]!r}")
