"""picture.openai: makes a picture with a service that has an OpenAI-compatible
images endpoint: POST <url>/images/generations from words, and
POST <url>/images/edits from words and pictures."""

import base64
import binascii
import json
import math
import os
import re
import time
import urllib.parse
import uuid

import png
from talk import Failed, answer, fail, http, json_of, number, progress, requests, text

DEFAULT_URL = "https://api.openai.com/v1"
# The person's OpenAI key goes to OpenAI's own address and nowhere else.
OPENAI_KEY = "OPENAI_API_KEY"
# The key for any other address, named apart so that a patch cannot send
# the OpenAI key to a host of its choosing by changing `url`.
OTHER_KEY = "OJ_IMAGES_KEY"
REFERENCES = ("image", "image2", "image3", "image4")
SHAPES = {"square": (1, 1), "wide": (3, 2), "tall": (2, 3)}
# What an old patch meant by a width or height it did not set.
OLD_SIDE = 1024
# The sizes each family of models makes, by shape.
SIZES = {
    "gpt-image": {"square": "1024x1024", "wide": "1536x1024", "tall": "1024x1536"},
    "dall-e-3": {"square": "1024x1024", "wide": "1792x1024", "tall": "1024x1792"},
    "dall-e-2": {"square": "1024x1024"},
}


def is_default(url):
    """Whether `url` is OpenAI's own API, exactly: https, api.openai.com on
    its usual port, /v1, with no name, password, query or fragment."""
    parts = urllib.parse.urlsplit(url)
    try:
        port = parts.port
    except ValueError:
        return False
    return (parts.scheme == "https" and parts.hostname == "api.openai.com"
            and parts.netloc.lower() in ("api.openai.com", "api.openai.com:443")
            and port in (None, 443) and parts.path.rstrip("/") == "/v1"
            and not parts.query and not parts.fragment)


def key_for(url):
    """(name, key) for `url`: OPENAI_API_KEY for OpenAI's own API, else
    OJ_IMAGES_KEY, or no key at all when that is not set."""
    if is_default(url):
        return OPENAI_KEY, os.environ.get(OPENAI_KEY, "")
    return OTHER_KEY, os.environ.get(OTHER_KEY, "")


def family(model):
    for name in ("dall-e-2", "dall-e-3"):
        if model.lower().startswith(name):
            return name
    return "gpt-image"


def size_of(inputs, model):
    """(size text, shape, note) for the request."""
    width, height = int(number(inputs, "width")), int(number(inputs, "height"))
    word = text(inputs, "shape").strip().lower() or "square"
    if width or height:
        note = "" if word == "square" else f"width and height are set, so shape {word} is not used"
        return f"{width or OLD_SIDE}x{height or OLD_SIDE}", word, note
    sizes = SIZES[family(model)]
    if word in SHAPES:
        asked, name = SHAPES[word], word
    else:
        found = re.fullmatch(r"(\d{1,5})\s*[:x/]\s*(\d{1,5})", word)
        if not found or 0 in (int(found[1]), int(found[2])):
            shown = word if len(word) <= 100 else word[:100] + "..."
            raise Failed(f"shape is square, wide, tall or two numbers such as 16:9, found '{shown}'")
        asked, name = (int(found[1]), int(found[2])), f"{found[1]}:{found[2]}"
    ratio = math.log(asked[0] / asked[1])
    near = min(sizes, key=lambda n: abs(math.log(SHAPES[n][0] / SHAPES[n][1]) - ratio))
    note = ""
    if asked[0] * SHAPES[near][1] != asked[1] * SHAPES[near][0]:
        note = f"{name} was asked; {model} makes {sizes[near]}, the nearest"
    return sizes[near], name, note


def reason(status, data, key_name, key):
    """The service's own reason for a refusal, in one line."""
    try:
        error = json.loads(data).get("error")
        said = error.get("message") if isinstance(error, dict) else error
    except (ValueError, AttributeError):
        said = None
    said = said or data[:300].decode("utf-8", "replace") or "no reason given"
    if status == 401:
        if not key:
            return (f"the service wants a key (HTTP 401): set {key_name} to your key for it "
                    f"and allow it with oj grant. {said}")
        return f"the service refused the key in {key_name} (HTTP 401): {said}"
    if status == 429:
        return f"the service says to slow down or that the account has no credit (HTTP 429): {said}"
    if status == 400 and ("safety" in str(said).lower() or "moderation" in str(said).lower()):
        return f"the service refused the prompt: {said}"
    return f"the service refused the request (HTTP {status}): {said}"


def multipart(fields, files):
    """A multipart/form-data body: (content type, bytes)."""
    boundary = uuid.uuid4().hex
    body = b""
    for name, value in fields:
        body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n"
                 f"{value}\r\n").encode()
    for name, filename, data in files:
        body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; "
                 f"filename=\"{filename}\"\r\nContent-Type: image/png\r\n\r\n").encode()
        body += data + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    return f"multipart/form-data; boundary={boundary}", body


def make(inputs):
    url = text(inputs, "url").strip().rstrip("/")
    if not re.match(r"https?://", url):
        raise Failed(f"url must start with https:// or http://, found '{url[:100]}'")
    references = [(port, inputs[port][1]) for port in REFERENCES if inputs[port][1]]
    prompt = text(inputs, "prompt")
    if not prompt.strip():
        # No words, nothing asked: as every generator does (the card shows
        # no failure for it). With pictures the service still wants words.
        raise Failed("write what to make in 'prompt'")
    key_name, key = key_for(url)
    if not key and key_name == OPENAI_KEY:
        raise Failed(f"set {OPENAI_KEY} to your key for the service before running oj")
    model = text(inputs, "model").strip()
    size, shape, note = size_of(inputs, model)
    notes = [note] if note else []
    headers = {"Authorization": "Bearer " + key} if key else {}
    progress(0.05, "sending")
    used = []
    if references:
        kind = family(model)
        if kind == "dall-e-3":
            raise Failed(f"{model} takes no picture in: use gpt-image-1, or unwire "
                         + ", ".join(port for port, _ in references))
        files = []
        for port, data in references:
            if kind == "dall-e-2" and files:
                break
            try:
                encoded = png.encode(*png.from_picture(data))
            except png.NotPicture as e:
                raise Failed(f"the picture in '{port}' could not be read: {e}")
            files.append(("image" if kind == "dall-e-2" else "image[]", f"{port}.png", encoded))
            used.append(port)
        if len(used) < len(references):
            notes.append(", ".join(port for port, _ in references[len(used):])
                         + f" not used: {model} takes one picture")
        content, body = multipart(
            [("model", model), ("prompt", prompt), ("n", "1"), ("size", size)], files)
        endpoint = "/images/edits"
    else:
        content, body = "application/json", json.dumps(
            {"model": model, "prompt": prompt, "n": 1, "size": size}).encode()
        endpoint = "/images/generations"
    progress(0.2, "making")
    started = time.monotonic()
    # A request that carries a key goes to this address and is not redirected.
    status, data = http("POST", url + endpoint, body, {"Content-Type": content, **headers},
                        timeout=number(inputs, "wait"), what="the images service", follow=False)
    if status != 200:
        raise Failed(reason(status, data, key_name, key))
    items = json_of(data, "the images service").get("data") or [{}]
    item = items[0] if isinstance(items, list) and isinstance(items[0], dict) else {}
    if item.get("b64_json"):
        try:
            image = base64.b64decode(item["b64_json"], validate=True)
        except (binascii.Error, ValueError):
            raise Failed("the service sent a picture that is not valid base64")
    elif item.get("url"):
        # Older models answer with a link to the picture instead. No key goes with it.
        progress(0.9, "fetching")
        left = max(1.0, number(inputs, "wait") - (time.monotonic() - started))
        status, image = http("GET", str(item["url"]), timeout=left, what="the picture's link")
        if status != 200:
            raise Failed(f"the picture's link answered HTTP {status}")
    else:
        raise Failed("the service answered without a picture: " + data[:300].decode("utf-8", "replace"))
    progress(0.95, "fetching")
    try:
        width, height, rgba = png.decode(image)
    except png.NotPicture as e:
        raise Failed(f"the service's picture could not be read: {e}")
    parts = ["OpenAI images" if is_default(url) else f"images at {urllib.parse.urlsplit(url).netloc}",
             model, f"{width}x{height} ({shape})"]
    if used:
        parts.append("from " + ", ".join(used))
    line = ", ".join(parts) + "".join(f". {n[0].upper()}{n[1:]}" for n in notes)
    revised = item.get("revised_prompt")
    if isinstance(revised, str) and revised.strip() and revised.strip() != prompt.strip():
        words = " ".join(revised.split())
        line += ". It changed the prompt to: " + (words if len(words) <= 300 else words[:300] + "...")
    return [("picture", "picture", png.picture(width, height, rgba)),
            ("said", "text", line.encode())]


for request in requests():
    try:
        answer(make(request))
    except Failed as e:
        fail(e)
    except Exception as e:  # anything else is a bug here, said plainly
        fail(f"picture.openai went wrong: {type(e).__name__}: {e}")
