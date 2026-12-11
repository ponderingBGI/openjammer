"""picture.comfyui: makes a picture with a ComfyUI server, over its HTTP API,
and follows the job on its WebSocket."""

import base64
import hashlib
import json
import os
import re
import select
import signal
import socket
import ssl
import struct
import threading
import time
import urllib.parse
import uuid

import png
from talk import Failed, answer, fail, http, json_of, number, origin, progress, requests, text

HERE = os.path.dirname(os.path.abspath(__file__))
REFERENCES = ("image", "image2", "image3", "image4")
# The proportions of the three shapes; `W:H` gives its own.
SHAPES = {"square": (1, 1), "wide": (3, 2), "tall": (2, 3)}
# What an old patch meant by a width or height it did not set.
OLD_SIDE = 512
LONGEST_SIDE = 4096
# The largest WebSocket message read (a preview picture is skipped whole).
LARGEST_MESSAGE = 16 << 20
GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
# How long the questions that take a stopped job off the server may take,
# all of them: the engine kills the worker 3 s after it tells it to stop.
STOPPING = 2.4
# How long they may take after a job failed, on top of its `wait`.
CLEANING = 5
# A whole text that is a dollar sign and a name: a place for an input.
PLACE = re.compile(r"\$[A-Za-z_][A-Za-z0-9_]*")


class Stopped(BaseException):
    """The engine told the worker to stop (SIGTERM): the job was cancelled,
    or its node's inputs changed. A BaseException, so that no `except
    Exception` takes it for a failure."""


def stopping(*_):
    raise Stopped()


class Deadline:
    """The `wait` of one job, which every question to the server keeps to:
    one time by which it ends, however its answers come in."""

    def __init__(self, seconds):
        self.seconds = seconds
        self.until = time.monotonic() + seconds

    def left(self, longest=60):
        """How long the next question may take, at most `longest`; Failed
        once the time is up."""
        left = self.until - time.monotonic()
        if left <= 0:
            raise Failed(f"ComfyUI did not finish in {self.seconds:g} s (raise 'wait' for slow models)")
        return min(longest, left)

    def ask(self, method, url, body=None, headers=None):
        """One question to the server, answered in the time left. Each read
        of an answer may wait only so long, not the answer as a whole, so the
        question is asked beside and not waited for past that time: an answer
        that comes in later, or keeps coming in past it, is no answer."""
        left = self.left()
        found = []

        def asking():
            try:
                found.append(http(method, url, body, headers, timeout=left, what="ComfyUI"))
            except Exception as e:
                found.append(e)

        beside = threading.Thread(target=asking, daemon=True)
        beside.start()
        beside.join(left)
        if not found or time.monotonic() >= self.until:
            raise Failed(f"ComfyUI at {origin(url)} did not answer in {round(left, 1):g} s")
        if isinstance(found[0], Exception):
            raise found[0]
        return found[0]


def base_url(server):
    server = server.strip().rstrip("/") or "127.0.0.1:8188"
    return server if "://" in server else "http://" + server


def workflow_for(name, picture):
    """The workflow named, or the shipped one that fits the inputs, and
    whether it is a shipped one."""
    own = bool(name.strip())
    name = name.strip() or ("img2img" if picture else "txt2img")
    if not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]*", name):
        raise Failed(f"workflow '{name[:100]}' is not a plain name: put the file in "
                     "this kind's workflows folder and name it without '.json'")
    path = os.path.join(HERE, "workflows", name.removesuffix(".json") + ".json")
    try:
        with open(path, encoding="utf-8") as file:
            graph = json.load(file)
    except FileNotFoundError:
        found = sorted(f[:-5] for f in os.listdir(os.path.join(HERE, "workflows"))
                       if f.endswith(".json"))
        raise Failed(f"there is no workflow '{name}' in this kind's workflows folder "
                     f"(it has: {', '.join(found)})")
    except ValueError as e:
        raise Failed(f"workflow '{name}' is not valid JSON ({e})")
    if not isinstance(graph, dict) or not all(
            isinstance(node, dict) and "class_type" in node for node in graph.values()):
        raise Failed(f"workflow '{name}' is not in ComfyUI's API format: "
                     "export it with 'Export (API)'")
    return name, graph, not own


def fill(value, values):
    """Put the inputs where the workflow says "$name", a whole text that is
    a dollar sign and a name. A name that is not an input fails, so that a
    typing error is not sent to the server; other texts ("$5 note") stay."""
    if isinstance(value, dict):
        return {key: fill(item, values) for key, item in value.items()}
    if isinstance(value, list):
        return [fill(item, values) for item in value]
    if isinstance(value, str) and PLACE.fullmatch(value):
        if value[1:] not in values:
            raise Failed(f"the workflow says '{value[:100]}', which is not one of: "
                         + ", ".join("$" + name for name in values))
        return values[value[1:]]
    return value


def places(value):
    """The names `fill` puts in: those of the values that are "$name", never
    a key, which `fill` leaves as it is."""
    if isinstance(value, dict):
        return set().union(*(places(item) for item in value.values()))
    if isinstance(value, list):
        return set().union(*(places(item) for item in value))
    return {value[1:]} if isinstance(value, str) and PLACE.fullmatch(value) else set()


def shape_of(word):
    """(name, (w, h)) for the `shape` input: square, wide, tall or W:H."""
    word = word.strip().lower() or "square"
    if word in SHAPES:
        return word, SHAPES[word]
    found = re.fullmatch(r"(\d{1,5})\s*[:x/]\s*(\d{1,5})", word)
    if not found or 0 in (int(found[1]), int(found[2])):
        shown = word if len(word) <= 100 else word[:100] + "..."
        raise Failed(f"shape is square, wide, tall or two numbers such as 16:9, found '{shown}'")
    return f"{found[1]}:{found[2]}", (int(found[1]), int(found[2]))


def size_of(inputs):
    """(width, height, shape, note): from `width` and `height` when either is
    set (as an older patch says it; the one not set is 512, as it was), else
    from `shape` with `size` as the short side. Stable Diffusion works in
    blocks of 8 pixels. The shape is read only when it gives the size."""
    width, height = int(number(inputs, "width")), int(number(inputs, "height"))
    if width or height:
        word = " ".join(text(inputs, "shape").lower().split()) or "square"
        word = word if len(word) <= 100 else word[:100] + "..."
        note = "" if word == "square" else f"width and height are set, so shape {word} is not used"
        return (max(64, (width or OLD_SIDE) // 8 * 8), max(64, (height or OLD_SIDE) // 8 * 8),
                word, note)
    shape, (w, h) = shape_of(text(inputs, "shape"))
    short = int(number(inputs, "size"))
    ratio = w / h
    long = short * max(ratio, 1 / ratio)
    if long > LONGEST_SIDE:
        short, long = short * LONGEST_SIDE / long, LONGEST_SIDE
    grid = lambda n: max(64, int(round(n / 8)) * 8)  # noqa: E731
    width, height = (grid(long), grid(short)) if ratio >= 1 else (grid(short), grid(long))
    return width, height, shape, ""


def checkpoints(base, deadline):
    """The checkpoints the server has, or None when it does not say."""
    status, data = deadline.ask("GET", base + "/object_info/CheckpointLoaderSimple")
    if status != 200:
        return None
    try:
        spec = json.loads(data)["CheckpointLoaderSimple"]["input"]["required"]["ckpt_name"]
    except (ValueError, KeyError, TypeError):
        return None
    # Older servers say [[names...], {...}], newer ones ["COMBO", {"options": [...]}].
    if isinstance(spec[0], list):
        return spec[0]
    if len(spec) > 1 and isinstance(spec[1], dict):
        return spec[1].get("options")
    return None


def upload(base, width, height, rgba, deadline):
    """Send a picture to the server's input folder and return its name there."""
    data = png.encode(width, height, rgba)
    name = "openjammer-" + hashlib.sha256(data).hexdigest()[:16] + ".png"
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n"
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; "
            f"filename=\"{name}\"\r\nContent-Type: image/png\r\n\r\n").encode()
    body += data + f"\r\n--{boundary}--\r\n".encode()
    status, reply = deadline.ask("POST", base + "/upload/image", body,
                                 {"Content-Type": f"multipart/form-data; boundary={boundary}"})
    if status != 200:
        raise Failed(f"ComfyUI refused the picture (HTTP {status}): {reply[:300]!r}")
    reply = json_of(reply, "ComfyUI")
    return "/".join(part for part in (reply.get("subfolder"), reply["name"]) if part)


def refusal(reply):
    """Why ComfyUI refused a workflow, in one line."""
    error = reply.get("error")
    said = error.get("message", "") if isinstance(error, dict) else str(error or "")
    for node, found in (reply.get("node_errors") or {}).items():
        for e in found.get("errors", []):
            said += f"; node {node} ({found.get('class_type', '?')}): " \
                    f"{e.get('message', '')}: {e.get('details', '')}"
    return said or json.dumps(reply)[:500]


def stop(base, prompt_id, deadline):
    """Ask the server to let go of a job, within `deadline`, and say what came
    of it: "cancelled" when the server took it off, "gone" when it is on the
    server's queue no more (it ended, or was never there), "running" when it
    runs on, "" when that is not known.

    A ComfyUI with `/api/jobs/<id>/cancel` (v0.26.0 on) takes the job off its
    queue, or interrupts it while it is the one running, in one step. An
    older one is only asked to delete it from its queue: its `/interrupt`
    may stop another job, so it is never sent (before v0.3.57 it reads no job
    and stops whatever runs; later it looks at the queue first, and another
    job may start before it interrupts)."""
    def listed(queue, key):
        return any(isinstance(item, list) and len(item) > 1 and item[1] == prompt_id
                   for item in queue.get(key, []))
    try:
        status, data = deadline.ask("POST", f"{base}/api/jobs/{urllib.parse.quote(prompt_id)}/cancel",
                                    b"{}", {"Content-Type": "application/json"})
        said = json.loads(data) if status == 200 else None
        if isinstance(said, dict) and isinstance(said.get("cancelled"), bool):
            return "cancelled" if said["cancelled"] else "gone"
        status, _ = deadline.ask("POST", base + "/queue", json.dumps({"delete": [prompt_id]}).encode(),
                                 {"Content-Type": "application/json"})
        asked, data = deadline.ask("GET", base + "/queue")
        queue = json.loads(data) if asked == 200 else None
        if isinstance(queue, dict):
            if listed(queue, "queue_running"):
                return "running"
            if status == 200 and not listed(queue, "queue_pending"):
                return "gone"
    except (Failed, ValueError, AttributeError, TypeError):
        pass
    return ""


def left_behind(stopped, known=True):
    """What became of a job that failed, as `stop` said it, for its fail line.
    With `known` False the server may have the job under an id of its own."""
    if stopped == "cancelled" or (known and stopped == "gone"):
        return "the job was taken off the server"
    if stopped == "running":
        return ("the job may still be running there: this ComfyUI cannot stop one job "
                "without stopping whatever runs, so stop it there if it should not finish")
    return ("taking the job off the server was tried; it may still be there: "
            "look at the server's queue before trying again")


def first_image(outputs):
    """The first image the workflow saved, by node number."""
    def order(node):
        return (0, int(node)) if node.isdigit() else (1, node)
    found = []
    for node in sorted(outputs, key=order):
        found += [image for image in outputs[node].get("images", [])]
    saved = [image for image in found if image.get("type") == "output"]
    return (saved or found or [None])[0]


class Watch:
    """ComfyUI's WebSocket (`/ws?clientId=...`), read for what it says of
    one job: when it starts, its steps done of its steps, and when it ends.
    Only what that needs of RFC 6455. A server without it, or one that says
    something this does not read, is followed by asking for its history
    alone: the job is the same, only the progress is coarser."""

    def __init__(self, base, client, until):
        """Opens it by `until`, a time.monotonic(), however its answer comes in."""
        def left():
            left = until - time.monotonic()
            if left <= 0:
                raise OSError("no WebSocket in time")
            return left
        parts = urllib.parse.urlsplit(base)
        secure = parts.scheme == "https"
        host, port = parts.hostname, parts.port or (443 if secure else 80)
        self.sock = socket.create_connection((host, port), timeout=left())
        if secure:
            self.sock = ssl.create_default_context().wrap_socket(self.sock, server_hostname=host)
        key = base64.b64encode(os.urandom(16))
        path = (parts.path.rstrip("/") + "/ws?clientId=" + client)
        self.sock.sendall((f"GET {path} HTTP/1.1\r\nHost: {parts.netloc}\r\nUpgrade: websocket\r\n"
                           "Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
                           f"Sec-WebSocket-Key: {key.decode()}\r\n\r\n").encode())
        head = b""
        while b"\r\n\r\n" not in head:
            self.sock.settimeout(left())
            more = self.sock.recv(4096)
            if not more or len(head) > 16384:
                raise OSError("no WebSocket")
            head += more
        head, self.buffer = head.split(b"\r\n\r\n", 1)
        lines = head.decode("latin-1").split("\r\n")
        accept = base64.b64encode(hashlib.sha1(key + GUID).digest()).decode()
        fields = {k.strip().lower(): v.strip() for k, _, v in
                  (line.partition(":") for line in lines[1:])}
        if " 101 " not in lines[0] + " " or fields.get("sec-websocket-accept") != accept:
            raise OSError("no WebSocket")

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass

    def frame(self):
        """One whole frame from the buffer, as (opcode, payload), or None."""
        data = self.buffer
        if len(data) < 2:
            return None
        opcode, size, at = data[0] & 15, data[1] & 127, 2
        if data[1] & 128:
            raise OSError("a masked frame from the server")
        if size == 126:
            if len(data) < 4:
                return None
            size, at = struct.unpack(">H", data[2:4])[0], 4
        elif size == 127:
            if len(data) < 10:
                return None
            size, at = struct.unpack(">Q", data[2:10])[0], 10
        if size > LARGEST_MESSAGE:
            raise OSError("a message too large")
        if len(data) < at + size:
            return None
        self.buffer = data[at + size:]
        return opcode, data[at:at + size]

    def messages(self, seconds):
        """The JSON text messages that come within `seconds`."""
        found, until = [], time.monotonic() + seconds
        while True:
            framed = self.frame()
            while framed:
                opcode, payload = framed
                if opcode == 1:
                    try:
                        found.append(json.loads(payload))
                    except ValueError:
                        pass
                elif opcode == 8:
                    raise OSError("closed")
                elif opcode == 9:  # a ping is answered with a pong, masked as a client must
                    mask = os.urandom(4)
                    body = bytes(b ^ mask[i % 4] for i, b in enumerate(payload[:125]))
                    self.sock.sendall(bytes([0x8A, 0x80 | len(body)]) + mask + body)
                framed = self.frame()
            left = until - time.monotonic()
            if left <= 0:
                return found
            ready, _, _ = select.select([self.sock], [], [], left) \
                if not (isinstance(self.sock, ssl.SSLSocket) and self.sock.pending()) else ([1], 0, 0)
            if not ready:
                return found
            more = self.sock.recv(1 << 16)
            if not more:
                raise OSError("closed")
            self.buffer += more


def follow(watch, prompt_id, state):
    """Read what the WebSocket said of the job in the next quarter second:
    progress as steps done of steps, and whether it has ended."""
    for message in watch.messages(0.25):
        if not isinstance(message, dict) or not isinstance(message.get("data"), dict):
            continue
        data, kind = message["data"], message.get("type")
        if data.get("prompt_id") not in (None, prompt_id):
            continue
        if kind == "execution_start" and data.get("prompt_id") == prompt_id:
            state["running"] = True
            forward(state, 0.15, "making")
        elif kind == "progress" and data.get("prompt_id", prompt_id) == prompt_id:
            try:
                done, steps = float(data["value"]), float(data["max"])
            except (KeyError, TypeError, ValueError):
                continue
            if steps > 0:
                state["running"] = True
                forward(state, 0.15 + 0.7 * min(1.0, done / steps), "making")
        elif kind in ("execution_success", "execution_error", "execution_interrupted") \
                or (kind == "executing" and data.get("node") is None
                    and data.get("prompt_id") == prompt_id):
            state["ended"] = True


def forward(state, amount, word):
    """Say how far the job is, never going back (a workflow with two samplers
    counts its steps twice)."""
    if amount > state["said"]:
        state["said"] = amount
        progress(amount, word)


def make(inputs):
    try:
        return making(inputs)
    except Failed as e:
        if str(e).startswith("cannot reach ComfyUI"):
            raise Failed(f"{e}. Start ComfyUI there, or set 'server' to where it runs")
        raise


def making(inputs):
    base = base_url(text(inputs, "server"))
    references = {port: inputs[port][1] for port in REFERENCES if inputs[port][1]}
    prompt = text(inputs, "prompt")
    if not prompt.strip() and not references:
        raise Failed("write what to make in 'prompt'")
    width, height, shape, size_note = size_of(inputs)
    deadline = Deadline(number(inputs, "wait"))
    take, seed = int(number(inputs, "take")), int(number(inputs, "seed"))
    values = {
        "prompt": prompt,
        "negative": text(inputs, "negative"),
        "checkpoint": text(inputs, "checkpoint").strip(),
        # The take is the seed: `seed` is the first take's, 1 unless set.
        # Not wrapped: ComfyUI takes seeds far larger than 2^24.
        "seed": seed + take - 1,
        "take": take,
        "steps": int(number(inputs, "steps")),
        "cfg": number(inputs, "cfg"),
        "width": width,
        "height": height,
        "strength": number(inputs, "strength"),
        "image": "", "image2": "", "image3": "", "image4": "",
    }
    name, graph, shipped = workflow_for(text(inputs, "workflow"), "image" in references)
    uses = places(graph)
    taken = [port for port in REFERENCES if port in uses and port in references]
    if not prompt.strip() and not taken:
        raise Failed("write what to make in 'prompt': with no words, a picture is used only "
                     + ("in 'image'" if shipped else f"where workflow '{name}' says $image to $image4"))
    notes = [size_note] if size_note else []
    if "checkpoint" in uses:
        have = checkpoints(base, deadline)
        if not values["checkpoint"]:
            listed = f" This server has: {', '.join(have)}." if have else ""
            raise Failed("name a checkpoint, such as checkpoint=\"model.safetensors\"." + listed)
        if have is not None and values["checkpoint"] not in have:
            raise Failed(f"ComfyUI has no checkpoint '{values['checkpoint']}'. "
                         f"It has: {', '.join(have) or 'none at all'}")
    unused, sent = [], []
    progress(0.05, "sending")
    for port in REFERENCES:
        if port in uses:
            if port not in references:
                raise Failed(f"this workflow needs a picture: wire one into '{port}'")
            try:
                values[port] = upload(base, *png.from_picture(references[port]), deadline)
            except png.NotPicture as e:
                raise Failed(f"the picture in '{port}' could not be read: {e}")
            sent.append(port)
        elif port in references:
            unused.append(port)
    if unused:
        notes.append(", ".join(unused) + (" not used: the shipped workflows take one picture, in 'image'"
                                          if shipped else f" not used: workflow '{name}' has no "
                                          + ", ".join("$" + port for port in unused)))
    client = uuid.uuid4().hex
    try:
        watch = Watch(base, client, time.monotonic() + deadline.left(5))
    except (OSError, ValueError):
        watch = None
    try:
        return run(base, graph, values, deadline, watch, client, {
            "name": name, "shipped": shipped, "shape": shape, "sent": sent, "notes": notes,
            "uses": uses})
    finally:
        if watch:
            watch.close()


def run(base, graph, values, deadline, watch, client, about):
    # The job's id: the one sent, until ComfyUI answers with its own (one
    # before v0.3.45 makes up its own and does not keep the one sent).
    job = {"id": str(uuid.uuid4())}
    body = json.dumps({"prompt": fill(graph, values), "prompt_id": job["id"],
                       "client_id": client}).encode()
    try:
        return following(base, body, job, deadline, watch, values, about)
    except Stopped:
        # Cancelled, or new inputs: the server lets go of this job, whether
        # it waits or runs, so that the next job does not wait behind it.
        # (Sent once the job may have reached the server: its id is ours
        # until the server says its own.)
        stop(base, job["id"], Deadline(STOPPING))
        raise


def following(base, body, job, deadline, watch, values, about):
    try:
        status, reply = deadline.ask("POST", base + "/prompt", body,
                                     {"Content-Type": "application/json"})
    except Failed as e:
        if str(e).startswith("cannot reach"):
            raise
        # The server may have the job and not have said so: it is asked to
        # let go of it by the id sent, which a newer ComfyUI keeps.
        raise Failed(f"{e}; {left_behind(stop(base, job['id'], Deadline(CLEANING)), known=False)}")
    reply = json_of(reply, "ComfyUI")
    if status != 200:
        raise Failed(f"ComfyUI refused the workflow: {refusal(reply)}")
    if isinstance(reply.get("prompt_id"), str):
        job["id"] = reply["prompt_id"]
    prompt_id = job["id"]
    state = {"said": 0.0, "running": False, "ended": False}
    forward(state, 0.1, "queued")
    until = deadline.until

    def late():
        stopped = stop(base, prompt_id, Deadline(CLEANING))
        return Failed(f"ComfyUI did not finish in {deadline.seconds:g} s "
                      f"({left_behind(stopped)}; raise 'wait' for slow models)")

    def ask(path):
        # No question waits longer than the job may still take.
        if time.monotonic() >= until:
            raise late()
        try:
            return deadline.ask("GET", base + path)
        except Failed as e:
            if time.monotonic() >= until:
                raise late() from None
            raise Failed(f"{e}; {left_behind(stop(base, prompt_id, Deadline(CLEANING)))}") from None

    asked = 0.0
    while True:
        if watch:
            try:
                follow(watch, prompt_id, state)
            except (OSError, ValueError):
                watch.close()
                watch = None
        # With the WebSocket the history is asked each second and as soon
        # as the job has ended; without it, four times a second.
        if not watch or state["ended"] or time.monotonic() - asked >= 1:
            asked = time.monotonic()
            status, data = ask("/history/" + prompt_id)
            history = json_of(data, "ComfyUI") if status == 200 else {}
            entry = history.get(prompt_id) if isinstance(history, dict) else None
            # ComfyUI writes a job's history when the job has ended, either way.
            if entry:
                break
            if not watch and not state["running"]:
                status, data = ask("/queue")
                queue = json_of(data, "ComfyUI") if status == 200 else {}
                running = queue.get("queue_running", []) if isinstance(queue, dict) else []
                if any(isinstance(item, list) and prompt_id in item for item in running):
                    state["running"] = True
                    forward(state, 0.3, "making")
        if not watch:
            time.sleep(min(0.25, max(0, until - time.monotonic())))
        elif time.monotonic() >= until:
            raise late()
    status_of = entry.get("status", {})
    if status_of.get("status_str") == "error":
        said = [m[1] for m in status_of.get("messages", [])
                if m and m[0] in ("execution_error", "execution_interrupted")]
        detail = said[0] if said else {}
        reason = detail.get("exception_message") or "it was stopped"
        raise Failed(f"ComfyUI failed the job in node {detail.get('node_id', '?')} "
                     f"({detail.get('node_type', '?')}): {reason.strip()}")
    image = first_image(entry.get("outputs", {}))
    if image is None:
        raise Failed("the workflow saved no picture: give it a SaveImage node")
    forward(state, 0.9, "fetching")
    query = urllib.parse.urlencode({key: image.get(key, "") for key in
                                    ("filename", "subfolder", "type")})
    try:
        status, data = deadline.ask("GET", base + "/view?" + query)
    except Failed:
        if time.monotonic() >= until:
            raise Failed(f"ComfyUI did not hand over the picture in {deadline.seconds:g} s "
                         "(raise 'wait' for slow models)") from None
        raise
    if status != 200:
        raise Failed(f"ComfyUI did not hand over the picture (HTTP {status})")
    try:
        width, height, rgba = png.decode(data)
    except png.NotPicture as e:
        raise Failed(f"ComfyUI's picture could not be read: {e}")
    return [("picture", "picture", png.picture(width, height, rgba)),
            ("said", "text", report(values, width, height, about).encode())]


def report(values, width, height, about):
    """One line: what was used, then what was not. A workflow of your own is
    said to use a checkpoint or a seed only when it says $checkpoint or $seed:
    what it holds itself is not known here."""
    parts = ["ComfyUI"]
    if not about["shipped"]:
        parts.append(f"workflow {about['name']}")
    if values["checkpoint"] and "checkpoint" in about["uses"]:
        parts.append(values["checkpoint"])
    parts.append(f"{width}x{height}" + (f" ({about['shape']})" if about["shape"] else ""))
    if "seed" in about["uses"]:
        parts.append(f"seed {values['seed']}")
    if about["sent"]:
        parts.append("from " + ", ".join(about["sent"]) +
                     (f" at strength {values['strength']:g}" if about["shipped"] else ""))
    line = ", ".join(parts)
    line += "".join(f". {note[0].upper()}{note[1:]}" for note in about["notes"])
    # A model's name or a shape may hold a line break; `said` is one line.
    return " ".join(line.split())


signal.signal(signal.SIGTERM, stopping)
try:
    for request in requests():
        try:
            answer(make(request))
        except Failed as e:
            fail(e)
        except Exception as e:  # anything else is a bug here, said plainly
            fail(f"picture.comfyui went wrong: {type(e).__name__}: {e}")
except Stopped:
    pass
