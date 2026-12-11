"""JPEG files to RGBA pixels, with the standard library only.

Reads what cameras and image services write: baseline and progressive JPEG
with Huffman coding, 8 bits a sample, greyscale, YCbCr or RGB, any sampling
of the colours (4:4:4, 4:2:2, 4:2:0 and others), and restart markers. It
does not read arithmetic coding, lossless or 12-bit JPEG, or CMYK.

Speed matters more than the last bit of accuracy: the inverse transform is
the floating point one of libjpeg (`jidctflt`), and colours that were stored
at half size are widened by repeating them. A picture of 1024 by 1024 is
read in a few seconds.
"""

import operator

# The place in the 8 by 8 block of each coefficient, in the order they are
# stored (the zig-zag).
ZIGZAG = (
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
    12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
    35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
    58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
)
# The scale of each row and column in the fast inverse transform.
AAN = (1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.541196100, 0.275899379)
# lim[v] is v held to 0..255, for v from -512 to 511: a negative index
# counts from the end, where the zeros are.
LIM = bytes(min(i, 255) for i in range(512)) + bytes(512)
# For reading a number of `size` bits: below half of its range it is negative.
HALF = [0] + [1 << (s - 1) for s in range(1, 17)]
LESS = [0] + [(1 << s) - 1 for s in range(1, 17)]
# The markers of frames this decoder does not read, and what they are.
OTHER_FRAMES = {
    0xC3: "lossless", 0xC5: "hierarchical", 0xC6: "hierarchical", 0xC7: "hierarchical",
    0xC9: "arithmetic-coded", 0xCA: "arithmetic-coded", 0xCB: "arithmetic-coded",
    0xCD: "arithmetic-coded", 0xCE: "arithmetic-coded", 0xCF: "arithmetic-coded",
}


class NotJpeg(Exception):
    """The bytes are not a JPEG this decoder reads."""


class Huffman:
    """One Huffman table, read with a look-up of the next 9 bits, and for
    the rare longer codes one look-up for each length."""

    def __init__(self, counts, symbols, ac):
        self.fast, self.slow = {}, {}
        code, at = 0, 0
        for length in range(1, 17):
            for _ in range(counts[length - 1]):
                symbol = symbols[at]
                at += 1
                entry = (length, symbol >> 4, symbol & 15) if ac else (length, symbol)
                bits = format(code, f"0{length}b")
                if length <= 9:
                    for rest in range(1 << (9 - length)):
                        self.fast[bits + (format(rest, f"0{9 - length}b") if length < 9 else "")] = entry
                else:
                    self.slow[bits] = entry
                code += 1
            code <<= 1

    def long_code(self, bits, at):
        """The entry of a code longer than 9 bits at `at`."""
        for length in range(10, 17):
            entry = self.slow.get(bits[at:at + length])
            if entry is not None:
                return entry
        raise NotJpeg("the JPEG's coded data is damaged")


class Component:
    def __init__(self, ident, h, v, table):
        self.ident, self.h, self.v, self.table = ident, h, v, table
        self.blocks = []
        self.per_line = self.lines = 0  # blocks, padded to whole MCUs
        self.used_per_line = self.used_lines = 0  # blocks that hold the picture


def decode(data):
    """Read a JPEG file into (width, height, RGBA bytes)."""
    data = bytes(data)
    if data[:2] != b"\xff\xd8":
        raise NotJpeg("it is not a JPEG")
    quant = {}
    tables = {}
    frame = None
    restart = 0
    adobe = None
    jfif = False
    progressive = False
    at = 2
    while True:
        at = data.find(b"\xff", at)
        if at < 0 or at + 1 >= len(data):
            break
        marker = data[at + 1]
        if marker in (0xFF, 0x00) or 0xD0 <= marker <= 0xD7 or marker == 0x01:
            at += 1
            continue
        if marker == 0xD9:  # the end
            break
        if at + 4 > len(data):
            raise NotJpeg("the JPEG is cut short")
        length = (data[at + 2] << 8) | data[at + 3]
        body = data[at + 4:at + 2 + length]
        if len(body) != length - 2 or length < 2:
            raise NotJpeg("the JPEG is cut short")
        at += 2 + length
        if marker == 0xDB:
            read_quant(body, quant)
        elif marker == 0xC4:
            read_huffman(body, tables)
        elif marker == 0xDD:
            restart = (body[0] << 8) | body[1] if len(body) >= 2 else 0
        elif marker == 0xE0 and body[:5] == b"JFIF\x00":
            jfif = True
        elif marker == 0xEE and body[:5] == b"Adobe" and len(body) >= 12:
            adobe = body[11]
        elif marker in (0xC0, 0xC1, 0xC2):
            if frame is not None:
                raise NotJpeg("the JPEG has more than one frame")
            frame = read_frame(body)
            progressive = marker == 0xC2
        elif marker in OTHER_FRAMES:
            raise NotJpeg(f"{OTHER_FRAMES[marker]} JPEGs are not read here")
        elif marker == 0xDA:
            if frame is None:
                raise NotJpeg("the JPEG's data comes before its frame")
            at = read_scan(data, at, body, frame, tables, restart, progressive)
    if frame is None:
        raise NotJpeg("the JPEG has no frame")
    width, height, components = frame
    planes = [to_plane(c, quant) for c in components]
    return width, height, to_rgba(width, height, components, planes, adobe, jfif)


def read_quant(body, quant):
    at = 0
    while at < len(body):
        precision, ident = body[at] >> 4, body[at] & 15
        at += 1
        if precision:
            values = [(body[at + 2 * i] << 8) | body[at + 2 * i + 1] for i in range(64)]
            at += 128
        else:
            values = list(body[at:at + 64])
            at += 64
        if len(values) != 64:
            raise NotJpeg("the JPEG's quantisation table is cut short")
        natural = [0] * 64
        for k, value in enumerate(values):
            natural[ZIGZAG[k]] = value
        quant[ident] = natural


def read_huffman(body, tables):
    at = 0
    while at + 17 <= len(body):
        kind, ident = body[at] >> 4, body[at] & 15
        counts = body[at + 1:at + 17]
        total = sum(counts)
        symbols = body[at + 17:at + 17 + total]
        if len(symbols) != total:
            raise NotJpeg("the JPEG's Huffman table is cut short")
        tables[(kind, ident)] = Huffman(counts, symbols, kind == 1)
        at += 17 + total


def read_frame(body):
    if len(body) < 6:
        raise NotJpeg("the JPEG's frame header is cut short")
    precision = body[0]
    height = (body[1] << 8) | body[2]
    width = (body[3] << 8) | body[4]
    count = body[5]
    if precision != 8:
        raise NotJpeg(f"{precision}-bit JPEGs are not read here")
    if width == 0 or height == 0 or width * height > 1 << 26:
        raise NotJpeg(f"a JPEG of {width} by {height} is not read here")
    if count not in (1, 3):
        raise NotJpeg(f"JPEGs of {count} colour channels (such as CMYK) are not read here")
    if len(body) < 6 + 3 * count:
        raise NotJpeg("the JPEG's frame header is cut short")
    components = []
    for i in range(count):
        ident, sampling, table = body[6 + 3 * i:9 + 3 * i]
        h, v = sampling >> 4, sampling & 15
        if not (1 <= h <= 4 and 1 <= v <= 4):
            raise NotJpeg("the JPEG's colour sampling is damaged")
        components.append(Component(ident, h, v, table))
    hmax = max(c.h for c in components)
    vmax = max(c.v for c in components)
    across = -(-width // (8 * hmax))
    down = -(-height // (8 * vmax))
    for c in components:
        c.per_line, c.lines = across * c.h, down * c.v
        c.used_per_line = -(-(-(-width * c.h // hmax)) // 8)
        c.used_lines = -(-(-(-height * c.v // vmax)) // 8)
        c.blocks = [None] * (c.per_line * c.lines)
    return width, height, components


def coded_data(data, at):
    """The coded data that starts at `at`, as one string of bits for each
    restart interval, and where it ends."""
    pieces, start, find = [], at, data.find
    while True:
        at = find(b"\xff", at)
        if at < 0 or at + 1 >= len(data):
            pieces.append(data[start:])
            at = len(data)
            break
        after = data[at + 1]
        if after == 0x00:
            at += 2
        elif 0xD0 <= after <= 0xD7:
            pieces.append(data[start:at])
            at += 2
            start = at
        elif after == 0xFF:
            at += 1
        else:
            pieces.append(data[start:at])
            break
    strings = []
    for piece in pieces:
        piece = piece.replace(b"\xff\x00", b"\xff")
        bits = format(int.from_bytes(piece, "big"), f"0{len(piece) * 8}b") if piece else ""
        strings.append(bits + "0" * 64)
    return strings, at


def read_scan(data, at, body, frame, tables, restart, progressive):
    width, height, components = frame
    count = body[0]
    by_id = {c.ident: c for c in components}
    chosen = []
    for i in range(count):
        ident, which = body[1 + 2 * i], body[2 + 2 * i]
        if ident not in by_id:
            raise NotJpeg("the JPEG's scan names a channel its frame does not have")
        chosen.append((by_id[ident], tables.get((0, which >> 4)), tables.get((1, which & 15))))
    start, end = body[1 + 2 * count], body[2 + 2 * count]
    high, low = body[3 + 2 * count] >> 4, body[3 + 2 * count] & 15
    strings, at = coded_data(data, at)
    if not progressive:
        start, end, high, low = 0, 63, 0, 0
    if start == 0:
        if any(dc is None for _, dc, _ in chosen) and high == 0:
            raise NotJpeg("the JPEG's scan uses a Huffman table it does not have")
        if not progressive and any(ac is None for _, _, ac in chosen):
            raise NotJpeg("the JPEG's scan uses a Huffman table it does not have")
    elif chosen[0][2] is None:
        raise NotJpeg("the JPEG's scan uses a Huffman table it does not have")
    if end > 63 or start > end or (start == 0 and end != 0 and progressive):
        raise NotJpeg("the JPEG's progressive scan is damaged")

    # Where each block of the scan is, in the order of the data.
    if len(chosen) == 1:
        c = chosen[0][0]
        order = [[(0, y * c.per_line + x)] for y in range(c.used_lines) for x in range(c.used_per_line)]
    else:
        hmax = max(c.h for c in components)
        vmax = max(c.v for c in components)
        across = -(-width // (8 * hmax))
        down = -(-height // (8 * vmax))
        order = []
        for my in range(down):
            for mx in range(across):
                unit = []
                for n, (c, _, _) in enumerate(chosen):
                    for v in range(c.v):
                        row = (my * c.v + v) * c.per_line + mx * c.h
                        for h in range(c.h):
                            unit.append((n, row + h))
                order.append(unit)
    interval = restart or len(order)
    for n, first in enumerate(range(0, len(order), interval)):
        bits = strings[n] if n < len(strings) else "0" * 64
        units = order[first:first + interval]
        try:
            if not progressive:
                baseline(bits, units, chosen)
            elif start == 0 and high == 0:
                dc_first(bits, units, chosen, low)
            elif start == 0:
                dc_refine(bits, units, chosen, low)
            elif high == 0:
                ac_first(bits, units, chosen[0], start, end, low)
            else:
                ac_refine(bits, units, chosen[0], start, end, low)
        except (KeyError, IndexError, ValueError, TypeError):
            raise NotJpeg("the JPEG's coded data is damaged")
    return at


def baseline(bits, units, chosen):
    """One restart interval of a baseline scan: every coefficient at once."""
    preds = [0] * len(chosen)
    parts = [(c.blocks, dc.fast, dc, ac.fast, ac) for c, dc, ac in chosen]
    zigzag, half, less = ZIGZAG, HALF, LESS
    p = 0
    for unit in units:
        for n, index in unit:
            blocks, dcfast, dc, acfast, ac = parts[n]
            entry = dcfast.get(bits[p:p + 9]) or dc.long_code(bits, p)
            p += entry[0]
            size = entry[1]
            if size:
                value = int(bits[p:p + size], 2)
                p += size
                if value < half[size]:
                    value -= less[size]
                preds[n] += value
            block = [0] * 64
            block[0] = preds[n]
            k = 1
            while k < 64:
                entry = acfast.get(bits[p:p + 9]) or ac.long_code(bits, p)
                p += entry[0]
                size = entry[2]
                if size:
                    k += entry[1]
                    value = int(bits[p:p + size], 2)
                    p += size
                    if value < half[size]:
                        value -= less[size]
                    block[zigzag[k]] = value
                    k += 1
                elif entry[1] == 15:
                    k += 16
                else:
                    break
            blocks[index] = block


def dc_first(bits, units, chosen, low):
    preds = [0] * len(chosen)
    half, less = HALF, LESS
    p = 0
    for unit in units:
        for n, index in unit:
            c, dc, _ = chosen[n]
            entry = dc.fast.get(bits[p:p + 9]) or dc.long_code(bits, p)
            p += entry[0]
            size = entry[1]
            if size:
                value = int(bits[p:p + size], 2)
                p += size
                if value < half[size]:
                    value -= less[size]
                preds[n] += value
            block = c.blocks[index]
            if block is None:
                block = c.blocks[index] = [0] * 64
            block[0] = preds[n] << low


def dc_refine(bits, units, chosen, low):
    p = 0
    bit = 1 << low
    for unit in units:
        for n, index in unit:
            c = chosen[n][0]
            if bits[p] == "1":
                block = c.blocks[index]
                if block is None:
                    block = c.blocks[index] = [0] * 64
                block[0] |= bit
            p += 1


def ac_first(bits, units, chosen, start, end, low):
    c, _, ac = chosen
    fast, blocks = ac.fast, c.blocks
    zigzag, half, less = ZIGZAG, HALF, LESS
    p = 0
    run = 0  # blocks left that have no more coefficients in this band
    for unit in units:
        index = unit[0][1]
        if run:
            run -= 1
            continue
        block = blocks[index]
        if block is None:
            block = blocks[index] = [0] * 64
        k = start
        while k <= end:
            entry = fast.get(bits[p:p + 9]) or ac.long_code(bits, p)
            p += entry[0]
            r, size = entry[1], entry[2]
            if size:
                k += r
                value = int(bits[p:p + size], 2)
                p += size
                if value < half[size]:
                    value -= less[size]
                block[zigzag[k]] = value << low
                k += 1
            elif r == 15:
                k += 16
            else:
                run = (1 << r) - 1
                if r:
                    run += int(bits[p:p + r], 2)
                    p += r
                break


def ac_refine(bits, units, chosen, start, end, low):
    c, _, ac = chosen
    fast, blocks = ac.fast, c.blocks
    zigzag = ZIGZAG
    bit = 1 << low
    p = 0
    run = 0
    for unit in units:
        index = unit[0][1]
        block = blocks[index]
        if block is None:
            block = blocks[index] = [0] * 64
        if run:
            run -= 1
            for k in range(start, end + 1):
                z = zigzag[k]
                if block[z]:
                    if bits[p] == "1" and not block[z] & bit:
                        block[z] += bit if block[z] > 0 else -bit
                    p += 1
            continue
        k = start
        while k <= end:
            entry = fast.get(bits[p:p + 9]) or ac.long_code(bits, p)
            p += entry[0]
            r, size = entry[1], entry[2]
            value = 0
            if size:
                value = bit if bits[p] == "1" else -bit
                p += 1
            elif r < 15:
                run = (1 << r) - 1
                if r:
                    run += int(bits[p:p + r], 2)
                    p += r
                r = 64  # the rest of the band only refines
            while k <= end:
                z = zigzag[k]
                k += 1
                if block[z]:
                    if bits[p] == "1" and not block[z] & bit:
                        block[z] += bit if block[z] > 0 else -bit
                    p += 1
                elif r == 0:
                    if value:
                        block[z] = value
                    break
                else:
                    r -= 1


def to_plane(c, quant):
    """The samples of one channel, from its blocks, as rows of
    `per_line * 8` bytes."""
    table = quant.get(c.table)
    if table is None:
        raise NotJpeg("the JPEG's channel uses a quantisation table it does not have")
    scale = [table[i] * AAN[i >> 3] * AAN[i & 7] / 8 for i in range(64)]
    stride = c.per_line * 8
    plane = bytearray(b"\x80" * (stride * c.lines * 8))
    lim = LIM
    ws = [0.0] * 64
    for index, b in enumerate(c.blocks):
        if b is None:
            continue
        base = (index // c.per_line) * 8 * stride + (index % c.per_line) * 8
        if not any(b[1:]):
            row = bytes((lim[int(b[0] * scale[0] + 128.5)],)) * 8
            for r in range(8):
                plane[base + r * stride:base + r * stride + 8] = row
            continue
        for x in range(8):
            if not (b[8 + x] or b[16 + x] or b[24 + x] or b[32 + x] or b[40 + x] or b[48 + x] or b[56 + x]):
                d = b[x] * scale[x]
                ws[x] = ws[8 + x] = ws[16 + x] = ws[24 + x] = ws[32 + x] = ws[40 + x] = ws[48 + x] = ws[56 + x] = d
                continue
            t0 = b[x] * scale[x]
            t1 = b[16 + x] * scale[16 + x]
            t2 = b[32 + x] * scale[32 + x]
            t3 = b[48 + x] * scale[48 + x]
            t10 = t0 + t2
            t11 = t0 - t2
            t13 = t1 + t3
            t12 = (t1 - t3) * 1.414213562 - t13
            t0 = t10 + t13
            t3 = t10 - t13
            t1 = t11 + t12
            t2 = t11 - t12
            t4 = b[8 + x] * scale[8 + x]
            t5 = b[24 + x] * scale[24 + x]
            t6 = b[40 + x] * scale[40 + x]
            t7 = b[56 + x] * scale[56 + x]
            z13 = t6 + t5
            z10 = t6 - t5
            z11 = t4 + t7
            z12 = t4 - t7
            t7 = z11 + z13
            t11 = (z11 - z13) * 1.414213562
            z5 = (z10 + z12) * 1.847759065
            t10 = 1.082392200 * z12 - z5
            t12 = -2.613125930 * z10 + z5
            t6 = t12 - t7
            t5 = t11 - t6
            t4 = t10 + t5
            ws[x] = t0 + t7
            ws[56 + x] = t0 - t7
            ws[8 + x] = t1 + t6
            ws[48 + x] = t1 - t6
            ws[16 + x] = t2 + t5
            ws[40 + x] = t2 - t5
            ws[32 + x] = t3 + t4
            ws[24 + x] = t3 - t4
        for y in range(8):
            o = y * 8
            w0, w1, w2, w3, w4, w5, w6, w7 = ws[o:o + 8]
            at = base + y * stride
            if not (w1 or w2 or w3 or w4 or w5 or w6 or w7):
                plane[at:at + 8] = bytes((lim[int(w0 + 128.5)],)) * 8
                continue
            t10 = w0 + w4
            t11 = w0 - w4
            t13 = w2 + w6
            t12 = (w2 - w6) * 1.414213562 - t13
            t0 = t10 + t13
            t3 = t10 - t13
            t1 = t11 + t12
            t2 = t11 - t12
            z13 = w5 + w3
            z10 = w5 - w3
            z11 = w1 + w7
            z12 = w1 - w7
            t7 = z11 + z13
            t11 = (z11 - z13) * 1.414213562
            z5 = (z10 + z12) * 1.847759065
            t10 = 1.082392200 * z12 - z5
            t12 = -2.613125930 * z10 + z5
            t6 = t12 - t7
            t5 = t11 - t6
            t4 = t10 + t5
            plane[at:at + 8] = bytes((
                lim[int(t0 + t7 + 128.5)], lim[int(t1 + t6 + 128.5)],
                lim[int(t2 + t5 + 128.5)], lim[int(t3 - t4 + 128.5)],
                lim[int(t3 + t4 + 128.5)], lim[int(t2 - t5 + 128.5)],
                lim[int(t1 - t6 + 128.5)], lim[int(t0 - t7 + 128.5)],
            ))
    return plane


def full_size(c, plane, width, height, hmax, vmax):
    """The channel at the picture's size, as `width * height` bytes: a
    channel stored smaller is widened by repeating its samples."""
    stride = c.per_line * 8
    across = hmax // c.h if hmax % c.h == 0 else 0
    columns = None if across in (1, 2) else [x * c.h // hmax for x in range(width)]
    out = bytearray(width * height)
    last, row = -1, b""
    for y in range(height):
        source = y * c.v // vmax
        if source != last:
            line = plane[source * stride:(source + 1) * stride]
            if across == 1:
                row = bytes(line[:width])
            elif across == 2:
                wide = bytearray(2 * len(line))
                wide[0::2] = line
                wide[1::2] = line
                row = bytes(wide[:width])
            else:
                row = bytes(map(line.__getitem__, columns))
            last = source
        out[y * width:(y + 1) * width] = row
    return out


def to_rgba(width, height, components, planes, adobe, jfif):
    hmax = max(c.h for c in components)
    vmax = max(c.v for c in components)
    channels = [full_size(c, p, width, height, hmax, vmax) for c, p in zip(components, planes)]
    count = width * height
    rgba = bytearray(count * 4)
    rgba[3::4] = b"\xff" * count
    if len(channels) == 1:
        for i in range(3):
            rgba[i::4] = channels[0]
        return bytes(rgba)
    rgb = adobe == 0 or (adobe is None and not jfif and
                         [c.ident for c in components] == [ord("R"), ord("G"), ord("B")])
    if rgb:
        for i in range(3):
            rgba[i::4] = channels[i]
        return bytes(rgba)
    y, cb, cr = channels
    lim = LIM.__getitem__
    add = operator.add
    red = [round(1.402 * (i - 128)) for i in range(256)]
    blue = [round(1.772 * (i - 128)) for i in range(256)]
    green = [round(-0.344136 * (b - 128) - 0.714136 * (r - 128))
             for b in range(256) for r in range(256)]
    rgba[0::4] = bytes(map(lim, map(add, y, map(red.__getitem__, cr))))
    rgba[2::4] = bytes(map(lim, map(add, y, map(blue.__getitem__, cb))))
    rgba[1::4] = bytes(map(lim, map(add, y, map(green.__getitem__,
                                                    map(operator.or_, map((256).__mul__, cb), cr)))))
    return bytes(rgba)
