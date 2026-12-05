"""picture.openai: makes a picture with a service that has an OpenAI-compatible
images endpoint, POST <url>/images/generations."""

import base64
import binascii
import json
import os
import time

import png
from talk import Failed, answer, fail, http, json_of, number, progress, requests, text

KEY = "OPENAI_API_KEY"


def reason(status, data):
    """The service's own reason for a refusal, in one line."""
    try:
        error = json.loads(data).get("error")
        said = error.get("message") if isinstance(error, dict) else error
    except (ValueError, AttributeError):
        said = None
    said = said or data[:300].decode("utf-8", "replace") or "no reason given"
    if status == 401:
        return f"the service refused the key in {KEY} (HTTP 401): {said}"
    if status == 429:
        return f"the service says to slow down or that the account has no credit (HTTP 429): {said}"
    return f"the service refused the request (HTTP {status}): {said}"


def make(inputs):
    url = text(inputs, "url").strip().rstrip("/")
    if "://" not in url:
        raise Failed(f"url must start with https:// or http://, found '{url}'")
    key = os.environ.get(KEY, "")
    if not key:
        raise Failed(f"set {KEY} to your key for the service before running oj")
    request = {
        "model": text(inputs, "model").strip(),
        "prompt": text(inputs, "prompt"),
        "n": 1,
        "size": f"{int(number(inputs, 'width'))}x{int(number(inputs, 'height'))}",
    }
    progress(0.1)
    started = time.monotonic()
    status, data = http(
        "POST", url + "/images/generations", json.dumps(request).encode(),
        {"Content-Type": "application/json", "Authorization": "Bearer " + key},
        timeout=number(inputs, "wait"), what="the images service")
    if status != 200:
        raise Failed(reason(status, data))
    items = json_of(data, "the images service").get("data") or [{}]
    item = items[0]
    if item.get("b64_json"):
        try:
            image = base64.b64decode(item["b64_json"], validate=True)
        except (binascii.Error, ValueError):
            raise Failed("the service sent a picture that is not valid base64")
    elif item.get("url"):
        # Older models answer with a link to the picture instead.
        progress(0.9)
        left = max(1.0, number(inputs, "wait") - (time.monotonic() - started))
        status, image = http("GET", item["url"], timeout=left, what="the picture's link")
        if status != 200:
            raise Failed(f"the picture's link answered HTTP {status}")
    else:
        raise Failed("the service answered without a picture: " + data[:300].decode("utf-8", "replace"))
    try:
        width, height, rgba = png.decode(image)
    except png.NotPicture as e:
        raise Failed(f"the service's picture could not be read: {e}")
    return [("picture", "picture", png.picture(width, height, rgba))]


for request in requests():
    try:
        answer(make(request))
    except Failed as e:
        fail(e)
    except Exception as e:  # anything else is a bug here, said plainly
        fail(f"picture.openai went wrong: {type(e).__name__}: {e}")
