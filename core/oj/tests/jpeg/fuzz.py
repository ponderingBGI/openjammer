"""Damaged and hostile JPEGs for picture.banana's jpeg.py, made the same way
every time: random corruptions of the fixtures (a fixed seed), and files
made to cost time or memory. Each must end in time with a picture or with
NotJpeg and one line. Prints one line per failure, then a summary.

    python3 -B fuzz.py <kind folder> <fixtures folder> <cases per fixture>
"""

import os
import random
import struct
import sys
import time

sys.path.insert(0, sys.argv[1])
import jpeg  # noqa: E402

FIXTURES = sys.argv[2]
CASES = int(sys.argv[3])
# The time a decode is given, and the most it may take with that.
GIVEN = 2.0
MOST = 6.0


def segments(data):
    """(marker, offset of the marker, length) of each segment before the
    first scan's data, and the scan's."""
    found, at = [], 2
    while at + 4 <= len(data) and data[at] == 0xFF:
        marker = data[at + 1]
        length = struct.unpack(">H", data[at + 2:at + 4])[0]
        found.append((marker, at, length))
        if marker == 0xDA:
            break
        at += 2 + length
    return found


def segment(marker, body):
    return bytes((0xFF, marker)) + struct.pack(">H", len(body) + 2) + body


def mutate(data, rng):
    data = bytearray(data)
    parts = segments(bytes(data))
    how = rng.randrange(12)
    if how == 0:  # bytes changed anywhere
        for _ in range(rng.randint(1, 8)):
            data[rng.randrange(len(data))] = rng.randrange(256)
    elif how == 1:  # cut short
        del data[rng.randrange(2, len(data)):]
    elif how == 2:  # a slice removed or repeated
        a = rng.randrange(len(data))
        b = min(len(data), a + rng.randint(1, 64))
        if rng.random() < 0.5:
            del data[a:b]
        else:
            data[a:a] = data[a:b] * rng.randint(1, 4)
    elif how == 3 and parts:  # a segment's length
        _, at, _ = rng.choice(parts)
        data[at + 2:at + 4] = struct.pack(">H", rng.choice((0, 1, 2, 3, rng.randrange(65536))))
    elif how == 4:  # the frame's size and sampling
        for marker, at, _ in parts:
            if marker in (0xC0, 0xC1, 0xC2):
                field = rng.choice(("size", "sampling", "count", "precision"))
                if field == "size":
                    data[at + 5:at + 9] = struct.pack(">HH", rng.choice((0, 1, 8193, 65535, 4097)),
                                                      rng.choice((0, 1, 8193, 65535, 4097)))
                elif field == "sampling":
                    data[at + 11 + 3 * rng.randrange(data[at + 9] or 1)] = rng.choice(
                        (0x00, 0x10, 0x01, 0x44, 0x55, 0xFF, 0x41, 0x14, 0x33))
                elif field == "count":
                    data[at + 9] = rng.choice((0, 2, 4, 255))
                else:
                    data[at + 4] = rng.choice((0, 7, 12, 16, 255))
    elif how == 5:  # a Huffman table's code lengths
        tables = [at for marker, at, _ in parts if marker == 0xC4]
        if tables:
            at = rng.choice(tables) + 5
            for _ in range(rng.randint(1, 4)):
                data[at + rng.randrange(16)] = rng.randrange(256)
    elif how == 6:  # a restart interval, wherever it is
        dri = segment(0xDD, struct.pack(">H", rng.choice((0, 1, 2, 3, 7, 65535))))
        at = parts[-1][1] if parts else 2
        data[at:at] = dri
    elif how == 7:  # restart markers in the coded data
        at = parts[-1][1] + 2 + parts[-1][2] if parts else 2
        for _ in range(rng.randint(1, 200)):
            spot = rng.randrange(min(at, len(data)), len(data) + 1)
            data[spot:spot] = bytes((0xFF, 0xD0 + rng.randrange(8)))
    elif how == 8 and parts:  # the scan header
        _, at, length = parts[-1]
        for _ in range(rng.randint(1, 3)):
            data[at + 4 + rng.randrange(max(1, length - 2))] = rng.randrange(256)
    elif how == 9:  # a scan repeated many times
        if parts and parts[-1][0] == 0xDA:
            _, at, length = parts[-1]
            header = bytes(data[at:at + 2 + length])
            end = bytes(data).find(b"\xff\xd9", at)
            scan = bytes(data[at:end if end > 0 else len(data)])
            data[at:at] = (scan if rng.random() < 0.5 else header) * rng.randint(2, 150)
    elif how == 10:  # the quantisation tables
        for marker, at, _ in parts:
            if marker == 0xDB:
                data[at + 4] = rng.choice((0x00, 0x10, 0x20, 0xF0, 0x0F))
                data[at + 5 + rng.randrange(64)] = rng.randrange(256)
    else:  # bytes of the coded data only
        start = parts[-1][1] + 2 + parts[-1][2] if parts else 2
        for _ in range(rng.randint(1, 16)):
            if start < len(data):
                data[rng.randrange(start, len(data))] = rng.randrange(256)
    return bytes(data)


def made(good):
    """Files made to cost time or memory, from one good file."""
    parts = segments(good)
    sof = next(at for marker, at, _ in parts if marker in (0xC0, 0xC1, 0xC2))
    sos = parts[-1][1]
    end = good.rfind(b"\xff\xd9")
    scan = good[sos:end]
    huge = bytearray(good)
    huge[sof + 5:sof + 9] = struct.pack(">HH", 4096, 4096)
    wide = bytearray(good)
    wide[sof + 5:sof + 9] = struct.pack(">HH", 1, 65535)
    many_tables = good[:sos] + segment(0xC4, bytes([0x10]) + bytes([1] + [0] * 15) + b"\x00") * 3000 + good[sos:]
    oversubscribed = good[:sos] + segment(0xC4, bytes([0x10]) + bytes([2] * 16) + bytes(32)) + good[sos:]
    many_rst = good[:end] + b"\xff\xd0" * 200000 + good[end:]
    many_scans = good[:end] + scan * 2000 + good[end:]
    many_segments = good[:sos] + segment(0xE1, b"x") * 5000 + good[sos:]
    no_scan = good[:sos] + b"\xff\xd9"
    no_end = good[:end]
    dri_one = good[:sos] + segment(0xDD, b"\x00\x01") + good[sos:]
    dri_short = good[:sos] + segment(0xDD, b"") + good[sos:]
    return [
        ("4096 by 4096 with the data of a small one", bytes(huge)),
        ("65535 pixels high", bytes(wide)),
        ("3000 Huffman tables", many_tables),
        ("an oversubscribed Huffman table", oversubscribed),
        ("200000 restart markers", many_rst),
        ("2000 scans", many_scans),
        ("5000 segments", many_segments),
        ("a frame and no scan", no_scan),
        ("no end", no_end),
        ("a restart after every unit, without markers", dri_one),
        ("a restart segment without a number", dri_short),
        ("a scan of nothing but 0xFF", good[:sos + 2 + parts[-1][2]] + b"\xff" * 100000 + b"\xff\xd9"),
    ]


def bomb(side):
    """A grey JPEG of `side` by `side` whose every block holds one flat
    value: two bits a block, so 64 KB for 4096 by 4096."""
    quant = segment(0xDB, bytes(1) + bytes([1] * 64))
    frame = segment(0xC0, bytes([8]) + struct.pack(">HH", side, side) + bytes([1, 1, 0x11, 0]))
    # One code of one bit in each table: size 0 for DC, the end of block for AC.
    tables = segment(0xC4, bytes([0x00, 1] + [0] * 15 + [0]) + bytes([0x10, 1] + [0] * 15 + [0]))
    scan = segment(0xDA, bytes([1, 1, 0x00, 0, 63, 0]))
    return b"\xff\xd8" + quant + frame + tables + scan + bytes(side * side // 64 * 2 // 8) + b"\xff\xd9"


def run(name, data, counts):
    started = time.monotonic()
    try:
        width, height, rgba = jpeg.decode(data, GIVEN)
        outcome = "read"
        if len(rgba) != width * height * 4:
            print(f"{name}: {len(rgba)} bytes for {width}x{height}")
            counts["failed"] += 1
    except jpeg.NotJpeg as e:
        outcome = "refused"
        line = str(e)
        if not line or "\n" in line or len(line) > 300:
            print(f"{name}: not one line: {line!r}")
            counts["failed"] += 1
    except Exception as e:
        print(f"{name}: {type(e).__name__}: {e}")
        counts["failed"] += 1
        outcome = "failed"
    took = time.monotonic() - started
    counts["slowest"] = max(counts["slowest"], took)
    if took > MOST:
        print(f"{name}: took {took:.1f} s")
        counts["failed"] += 1
    counts[outcome] = counts.get(outcome, 0) + 1


counts = {"failed": 0, "slowest": 0.0}
names = sorted(n for n in os.listdir(FIXTURES) if n.endswith(".jpg"))
for name in names:
    good = open(os.path.join(FIXTURES, name), "rb").read()
    rng = random.Random(f"{name} {CASES}")
    for case in range(CASES):
        run(f"{name} #{case}", mutate(good, rng), counts)
    for what, data in made(good):
        run(f"{name}: {what}", data, counts)
run("a 64 KB file of 4096 by 4096 (a decompression bomb)", bomb(4096), counts)
# Given a tenth of a second, a big one stops soon after.
started = time.monotonic()
try:
    jpeg.decode(bomb(4096), 0.1)
    print("the bomb was read in 0.1 s")
    counts["failed"] += 1
except jpeg.NotJpeg as e:
    if str(e) != "the JPEG takes longer than 0.1 s to read" or time.monotonic() - started > 1.0:
        print(f"the bomb given 0.1 s: {e} after {time.monotonic() - started:.2f} s")
        counts["failed"] += 1
w, h, rgba = jpeg.decode(bomb(64))
if (w, h, rgba[:4]) != (64, 64, b"\x80\x80\x80\xff"):
    print(f"the small bomb reads as {w}x{h} {rgba[:4]!r}")
    counts["failed"] += 1
print(f"cases {sum(counts.get(k, 0) for k in ('read', 'refused', 'failed'))} read {counts.get('read', 0)} "
      f"refused {counts.get('refused', 0)} failures {counts['failed']} slowest {counts['slowest']:.2f} s")
