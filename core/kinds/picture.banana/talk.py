"""The conversation with the engine, and plain HTTP, with the standard library only.

The engine sends `run`, a line `in <port> <type> <bytes>` with those bytes and
a new line for each input, then `end`. The answer is `progress` lines, then an
`out` line with its bytes for each output and `done`, or `fail <reason>`.
This file is the same in every kind that uses it.
"""

import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request


# The longest line the engine reads from a worker, in bytes.
LINE = 4096
# The most an answer over HTTP may hold: a picture larger than this is not read.
LARGEST_ANSWER = 64 << 20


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


def progress(amount, word=""):
    """How far the job is, and a word for what it is doing (letters only, at
    most 16: queued, making, fetching), for the person who waits."""
    word = word if re.fullmatch(r"[A-Za-z]{1,16}", word or "") else ""
    say(f"progress {min(1.0, max(0.0, amount)):.2f} {word}".rstrip())


def answer(outputs):
    """Send every output, as (port, type, bytes), then `done`."""
    out = sys.stdout.buffer
    for port, kind, data in outputs:
        out.write(f"out {port} {kind} {len(data)}\n".encode() + data + b"\n")
    out.write(b"done\n")
    out.flush()


def fail(reason):
    """Send `fail` with `reason` on one line that fits the engine's limit,
    counted in bytes and cut where a character ends."""
    words = " ".join(str(reason).split()).encode()
    room = LINE - len(b"fail \n")
    if len(words) > room:
        words = words[:room - 3].decode("utf-8", "ignore").encode() + b"..."
    say("fail " + words.decode())


def text(inputs, port):
    return inputs[port][1].decode("utf-8", "replace")


def number(inputs, port):
    return float(inputs[port][1].decode())


class Stay(urllib.request.HTTPRedirectHandler):
    """Follows no redirect: what a request carries goes to the address it
    names and nowhere else."""

    def redirect_request(self, *_):
        return None


STAYING = urllib.request.build_opener(Stay)


def bounded(reply, what):
    data = reply.read(LARGEST_ANSWER + 1)
    if len(data) > LARGEST_ANSWER:
        raise Failed(f"{what} answered with more than {LARGEST_ANSWER >> 20} MiB")
    return data


def http(method, url, body=None, headers=None, timeout=60, what="the server", follow=True):
    """Make one request over http or https and return (status, bytes). A status
    of 400 or more is returned too, so that the caller can read the server's
    reason. An answer is read up to LARGEST_ANSWER. With `follow` False a
    redirect is not followed and comes back as its status."""
    if urllib.parse.urlsplit(url).scheme not in ("http", "https"):
        raise Failed(f"{what} is reached over http:// or https:// only, not '{url[:100]}'")
    request = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        opener = urllib.request.urlopen if follow else STAYING.open
        with opener(request, timeout=timeout) as reply:
            return reply.status, bounded(reply, what)
    except urllib.error.HTTPError as e:
        return e.code, bounded(e, what)
    except urllib.error.URLError as e:
        reason = getattr(e.reason, "strerror", None) or e.reason
        raise Failed(f"cannot reach {what} at {origin(url)}: {reason}")
    except TimeoutError:
        raise Failed(f"{what} at {origin(url)} did not answer in {round(timeout, 1):g} s")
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
