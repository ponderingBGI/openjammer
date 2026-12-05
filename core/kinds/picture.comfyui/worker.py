"""picture.comfyui: makes a picture with a ComfyUI server, over its HTTP API."""

import hashlib
import json
import os
import re
import time
import urllib.parse
import uuid

import png
from talk import Failed, answer, fail, http, json_of, number, progress, requests, text

HERE = os.path.dirname(os.path.abspath(__file__))


def base_url(server):
    server = server.strip().rstrip("/") or "127.0.0.1:8188"
    return server if "://" in server else "http://" + server


def workflow_for(name, picture):
    """The workflow named, or the shipped one that fits the inputs."""
    name = name.strip() or ("img2img" if picture else "txt2img")
    if not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]*", name):
        raise Failed(f"workflow '{name}' is not a plain name: put the file in "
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
    return graph


def fill(value, values):
    """Put the inputs where the workflow says "$name"."""
    if isinstance(value, dict):
        return {key: fill(item, values) for key, item in value.items()}
    if isinstance(value, list):
        return [fill(item, values) for item in value]
    if isinstance(value, str) and value.startswith("$"):
        if value[1:] not in values:
            raise Failed(f"the workflow says '{value}', which is not one of: "
                         + ", ".join("$" + name for name in values))
        return values[value[1:]]
    return value


def checkpoints(base):
    """The checkpoints the server has, or None when it does not say."""
    status, data = http("GET", base + "/object_info/CheckpointLoaderSimple", what="ComfyUI")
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


def upload(base, width, height, rgba):
    """Send a picture to the server's input folder and return its name there."""
    data = png.encode(width, height, rgba)
    name = "openjammer-" + hashlib.sha256(data).hexdigest()[:16] + ".png"
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n"
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; "
            f"filename=\"{name}\"\r\nContent-Type: image/png\r\n\r\n").encode()
    body += data + f"\r\n--{boundary}--\r\n".encode()
    status, reply = http("POST", base + "/upload/image", body,
                         {"Content-Type": f"multipart/form-data; boundary={boundary}"},
                         what="ComfyUI")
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


def stop(base, prompt_id):
    """Take a job that ran out of time off the server's queue, or stop it."""
    try:
        http("POST", base + "/queue", json.dumps({"delete": [prompt_id]}).encode(),
             {"Content-Type": "application/json"}, timeout=5, what="ComfyUI")
        http("POST", base + "/interrupt", json.dumps({"prompt_id": prompt_id}).encode(),
             {"Content-Type": "application/json"}, timeout=5, what="ComfyUI")
    except Failed:
        pass


def first_image(outputs):
    """The first image the workflow saved, by node number."""
    def order(node):
        return (0, int(node)) if node.isdigit() else (1, node)
    found = []
    for node in sorted(outputs, key=order):
        found += [image for image in outputs[node].get("images", [])]
    saved = [image for image in found if image.get("type") == "output"]
    return (saved or found or [None])[0]


def make(inputs):
    base = base_url(text(inputs, "server"))
    picture = inputs["image"][1]
    values = {
        "prompt": text(inputs, "prompt"),
        "negative": text(inputs, "negative"),
        "checkpoint": text(inputs, "checkpoint").strip(),
        "seed": int(number(inputs, "seed")),
        "steps": int(number(inputs, "steps")),
        "cfg": number(inputs, "cfg"),
        # Stable Diffusion works in blocks of 8 pixels.
        "width": max(64, int(number(inputs, "width")) // 8 * 8),
        "height": max(64, int(number(inputs, "height")) // 8 * 8),
        "strength": number(inputs, "strength"),
        "image": "",
    }
    graph = workflow_for(text(inputs, "workflow"), picture)
    uses = json.dumps(graph)
    if '"$checkpoint"' in uses:
        have = checkpoints(base)
        if not values["checkpoint"]:
            listed = f" This server has: {', '.join(have)}." if have else ""
            raise Failed("name a checkpoint, such as checkpoint=\"model.safetensors\"." + listed)
        if have is not None and values["checkpoint"] not in have:
            raise Failed(f"ComfyUI has no checkpoint '{values['checkpoint']}'. "
                         f"It has: {', '.join(have) or 'none at all'}")
    if '"$image"' in uses:
        if not picture:
            raise Failed("this workflow needs a picture: wire one into 'image'")
        values["image"] = upload(base, *png.from_picture(picture))
    progress(0.1)
    prompt_id = str(uuid.uuid4())
    body = json.dumps({"prompt": fill(graph, values), "prompt_id": prompt_id,
                       "client_id": "openjammer"}).encode()
    status, reply = http("POST", base + "/prompt", body,
                         {"Content-Type": "application/json"}, what="ComfyUI")
    reply = json_of(reply, "ComfyUI")
    if status != 200:
        raise Failed(f"ComfyUI refused the workflow: {refusal(reply)}")
    prompt_id = reply.get("prompt_id", prompt_id)
    until = time.monotonic() + number(inputs, "wait")
    running = False

    def late():
        stop(base, prompt_id)
        return Failed(f"ComfyUI did not finish in {number(inputs, 'wait'):g} s "
                      "(the job was taken off its queue; raise 'wait' for slow models)")

    def ask(path):
        # No question waits longer than the job may still take.
        left = until - time.monotonic()
        if left <= 0:
            raise late()
        try:
            return http("GET", base + path, timeout=min(60, left), what="ComfyUI")
        except Failed:
            if time.monotonic() >= until:
                raise late() from None
            stop(base, prompt_id)
            raise

    while True:
        status, data = ask("/history/" + prompt_id)
        entry = json_of(data, "ComfyUI").get(prompt_id) if status == 200 else None
        # ComfyUI writes a job's history when the job has ended, either way.
        if entry:
            break
        if not running:
            status, data = ask("/queue")
            queue = json_of(data, "ComfyUI") if status == 200 else {}
            if any(prompt_id in item for item in queue.get("queue_running", [])):
                running = True
                progress(0.3)
        time.sleep(min(0.25, max(0, until - time.monotonic())))
    state = entry.get("status", {})
    if state.get("status_str") == "error":
        said = [m[1] for m in state.get("messages", [])
                if m and m[0] in ("execution_error", "execution_interrupted")]
        detail = said[0] if said else {}
        reason = detail.get("exception_message") or "it was stopped"
        raise Failed(f"ComfyUI failed the job in node {detail.get('node_id', '?')} "
                     f"({detail.get('node_type', '?')}): {reason.strip()}")
    image = first_image(entry.get("outputs", {}))
    if image is None:
        raise Failed("the workflow saved no picture: give it a SaveImage node")
    progress(0.9)
    query = urllib.parse.urlencode({key: image.get(key, "") for key in
                                    ("filename", "subfolder", "type")})
    status, data = http("GET", base + "/view?" + query, what="ComfyUI")
    if status != 200:
        raise Failed(f"ComfyUI did not hand over the picture (HTTP {status})")
    try:
        width, height, rgba = png.decode(data)
    except png.NotPicture as e:
        raise Failed(f"ComfyUI's picture could not be read: {e}")
    return [("picture", "picture", png.picture(width, height, rgba))]


for request in requests():
    try:
        answer(make(request))
    except Failed as e:
        fail(e)
    except Exception as e:  # anything else is a bug here, said plainly
        fail(f"picture.comfyui went wrong: {type(e).__name__}: {e}")
