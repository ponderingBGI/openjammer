"""PNG files to and from the picture of a patch, with the standard library only.

A picture travels as 16 bytes of header (width, height, the format word 1 and
a spare word, each four bytes with the low byte first) and then four sRGB
bytes a pixel, rows from the top. This file is the same in every kind that
uses it.
"""

import struct
import zlib

SIGNATURE = b"\x89PNG\r\n\x1a\n"
# Channels per pixel for each colour type: grey, RGB, palette, grey and alpha, RGBA.
CHANNELS = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}


class NotPicture(Exception):
    """The bytes are not a PNG this decoder reads."""


# The largest picture read: a damaged or hostile file fails with a line
# instead of filling the worker's memory.
LONGEST_SIDE = 8192
MOST_PIXELS = 1 << 24


def decode(data):
    """Read a PNG file into (width, height, RGBA bytes). It is held to one
    header, which comes first, to a size read here, and to pixels that
    unpack to exactly what that header says, unpacked no further than that."""
    if not data.startswith(SIGNATURE):
        kind = "a JPEG" if data[:3] == b"\xff\xd8\xff" else (
            "a WebP" if data[8:12] == b"WEBP" else "not a PNG")
        raise NotPicture(f"the picture it sent is {kind} ({len(data)} bytes)")
    at, idat, palette, alpha, heads = 8, [], b"", b"", []
    while at + 8 <= len(data):
        length, name = struct.unpack(">I4s", data[at:at + 8])
        body = data[at + 8:at + 8 + length]
        if len(body) != length:
            raise NotPicture("the PNG is cut short")
        if not heads and name != b"IHDR":
            raise NotPicture("the PNG does not start with its header")
        at += 12 + length
        if name == b"IHDR":
            heads.append(body)
        elif name == b"PLTE":
            palette = body
        elif name == b"tRNS":
            alpha = body
        elif name == b"IDAT":
            idat.append(body)
        elif name == b"IEND":
            break
    if not heads:
        raise NotPicture("the PNG has no header")
    if len(heads) > 1:
        raise NotPicture("the PNG has more than one header")
    if len(heads[0]) != 13:
        raise NotPicture("the PNG's header is damaged")
    width, height, depth, colour, _, _, interlace = struct.unpack(">IIBBBBB", heads[0])
    if width == 0 or height == 0 or width > LONGEST_SIDE or height > LONGEST_SIDE \
            or width * height > MOST_PIXELS:
        raise NotPicture(f"a PNG of {width} by {height} is not read here: at most "
                         f"{LONGEST_SIDE} pixels a side and {MOST_PIXELS >> 20} megapixels")
    if colour not in CHANNELS or depth not in (8, 16) or (colour == 3 and depth != 8):
        raise NotPicture(f"PNGs of {depth} bits in colour type {colour} are not read here")
    if interlace:
        raise NotPicture("interlaced PNGs are not read here")
    step = CHANNELS[colour] * depth // 8
    stride = width * step
    size = height * (stride + 1)
    unpack = zlib.decompressobj()
    try:
        raw = unpack.decompress(b"".join(idat), size + 1)
    except zlib.error as e:
        raise NotPicture(f"the PNG's pixels are damaged ({e})")
    if len(raw) > size:
        raise NotPicture("the PNG's pixels unpack to more than its header says")
    if len(raw) < size or not unpack.eof:
        raise NotPicture("the PNG has fewer pixels than its header says")
    try:
        rows = unfilter(raw, height, stride, step)
        if depth == 16:
            rows = rows[0::2]  # the high byte of each sample
        return width, height, to_rgba(rows, colour, palette, alpha)
    except NotPicture:
        raise
    except Exception:
        raise NotPicture("the PNG is damaged")


def unfilter(raw, height, stride, step):
    """Undo the filter in front of each row."""
    out = bytearray(height * stride)
    prior = bytearray(stride)
    for y in range(height):
        start = y * (stride + 1)
        kind = raw[start]
        row = bytearray(raw[start + 1:start + 1 + stride])
        if kind == 1:
            for i in range(step, stride):
                row[i] = (row[i] + row[i - step]) & 255
        elif kind == 2:
            row = bytearray((a + b) & 255 for a, b in zip(row, prior))
        elif kind == 3:
            for i in range(stride):
                left = row[i - step] if i >= step else 0
                row[i] = (row[i] + ((left + prior[i]) >> 1)) & 255
        elif kind == 4:
            for i in range(stride):
                a = row[i - step] if i >= step else 0
                b = prior[i]
                c = prior[i - step] if i >= step else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                near = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                row[i] = (row[i] + near) & 255
        elif kind != 0:
            raise NotPicture(f"the PNG has a row with the unknown filter {kind}")
        out[y * stride:(y + 1) * stride] = row
        prior = row
    return bytes(out)


def to_rgba(pixels, colour, palette, alpha):
    """Turn 8-bit samples of any colour type into RGBA."""
    count = len(pixels) // CHANNELS[colour]
    rgba = bytearray(count * 4)
    if colour == 6:
        return bytes(pixels)
    if colour == 2:
        for i in range(3):
            rgba[i::4] = pixels[i::3]
        rgba[3::4] = b"\xff" * count
    elif colour == 0:
        for i in range(3):
            rgba[i::4] = pixels
        rgba[3::4] = b"\xff" * count
    elif colour == 4:
        for i in range(3):
            rgba[i::4] = pixels[0::2]
        rgba[3::4] = pixels[1::2]
    else:
        entries = len(palette) // 3
        table = [palette[i * 3:i * 3 + 3] + bytes([alpha[i] if i < len(alpha) else 255])
                 for i in range(entries)]
        if any(index >= entries for index in set(pixels)):
            raise NotPicture("the PNG names a colour its palette does not have")
        rgba = b"".join(table[index] for index in pixels)
    return bytes(rgba)


def picture(width, height, rgba):
    """The picture of a patch, as it travels to the engine."""
    return struct.pack("<IIII", width, height, 1, 0) + rgba


def from_picture(data):
    """(width, height, RGBA bytes) of a picture from the engine."""
    if len(data) < 16:
        raise NotPicture("the picture it was given is too short")
    width, height, form, _ = struct.unpack("<IIII", data[:16])
    if form != 1 or len(data) != 16 + width * height * 4:
        raise NotPicture("the picture it was given does not match its size")
    return width, height, data[16:]


def encode(width, height, rgba):
    """Write RGBA pixels as a PNG file, compressed."""
    stride = width * 4
    rows = b"".join(b"\x00" + rgba[y * stride:(y + 1) * stride] for y in range(height))

    def chunk(name, body):
        crc = zlib.crc32(name + body) & 0xFFFFFFFF
        return struct.pack(">I", len(body)) + name + body + struct.pack(">I", crc)

    head = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (SIGNATURE + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(rows, 6))
            + chunk(b"IEND", b""))
