"""Makes the sound of an instrument for the kind `audio.multisample` out of
recordings: cut to where they begin, looped, even in loudness from key to key,
and encoded. README.md in this folder says how to run it."""

import hashlib
import os
import re
import struct
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
from pathlib import Path

import numpy as np
import soundfile
from scipy import signal

SLICE = 20
SOUNDS = Path(__file__).resolve().parent.parent
NAMES = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def key_of(name):
    """The MIDI key of a note name: C4 is 60."""
    m = re.fullmatch(r"([A-Ga-g])([#sb]?)(-?\d)", name)
    sharp = {"#": 1, "s": 1, "b": -1, "": 0}[m[2]]
    return NAMES[m[1].upper()] + sharp + 12 * (int(m[3]) + 1)


def load(path):
    """Samples as (frames, 2 or 1), and their rate."""
    x, rate = soundfile.read(str(path), dtype="float32", always_2d=True)
    return (x[:, :2] if x.shape[1] > 2 else x), rate


def resample(x, rate, to):
    if rate == to:
        return x
    f = Fraction(to, rate)
    return signal.resample_poly(x, f.numerator, f.denominator, axis=0).astype("float32")


def heard(x, rate):
    """x as an ear weighs it (the K-weighting of BS.1770), both sides summed
    as power."""
    out = 0
    sos = _weighting(rate)
    for c in range(x.shape[1]):
        out = out + signal.sosfilt(sos, x[:, c]) ** 2
    return out / x.shape[1] * 2


_kept = {}


def _weighting(rate):
    if rate in _kept:
        return _kept[rate]
    w = 2 * np.pi * 1681.97 / rate
    a = 10 ** (4.0 / 40)
    al = np.sin(w) / (2 * 0.7071)
    c = np.cos(w)
    s = 2 * np.sqrt(a) * al
    b0 = a * ((a + 1) + (a - 1) * c + s)
    b1 = -2 * a * ((a - 1) + (a + 1) * c)
    b2 = a * ((a + 1) + (a - 1) * c - s)
    a0 = (a + 1) - (a - 1) * c + s
    a1 = 2 * ((a - 1) - (a + 1) * c)
    a2 = (a + 1) - (a - 1) * c - s
    shelf = [b0 / a0, b1 / a0, b2 / a0, 1, a1 / a0, a2 / a0]
    high = signal.butter(2, 38, "highpass", fs=rate, output="sos")
    _kept[rate] = np.vstack([shelf, high])
    return _kept[rate]


def loudness(x, rate, seconds=0.4, within=1.5):
    """The loudest `seconds` of the first `within`, in dB."""
    p = heard(x[: int(within * rate)], rate)
    n = min(len(p), int(seconds * rate))
    total = np.concatenate([[0], np.cumsum(p, dtype="float64")])
    return 10 * np.log10(np.max(total[n:] - total[:-n]) / int(seconds * rate) + 1e-12)


def begin(x, rate, under=36, before=0.001, look=1.0):
    """Cut what lies before the sound: up to `before` seconds ahead of where
    it first comes within `under` dB of its peak."""
    level = np.abs(x).max(axis=1)
    peak = level[: int(look * rate)].max()
    first = int(np.argmax(level > peak * 10 ** (-under / 20)))
    start = max(0, first - int(before * rate))
    x = x[start:].copy()
    n = max(2, min(int(before * rate * 0.8), 200))
    x[:n] *= np.linspace(0, 1, n)[:, None]
    return x


def pressed(x, db):
    """The tips of a hit rounded off by up to `db`, as tape does."""
    if not db:
        return x
    drive = 10 ** (db / 20)
    peak = np.abs(x).max()
    return (np.tanh(x / peak * drive) * peak / drive).astype("float32")


def fade(x, rate, seconds):
    n = min(len(x), int(seconds * rate))
    x = x.copy()
    x[-n:] *= (np.cos(np.linspace(0, np.pi, n))[:, None] + 1) / 2
    return x


def quiet_end(x, rate, under=66, seconds=0.15):
    """Cut a sound where it has died away."""
    n = int(0.03 * rate)
    p = np.sqrt(np.convolve((x**2).mean(axis=1), np.ones(n) / n, "same"))
    above = np.nonzero(p > p.max() * 10 ** (-under / 20))[0]
    end = min(len(x), int(above[-1] + seconds * rate)) if len(above) else len(x)
    return fade(x[:end], rate, seconds)


def cents_off(x, rate, key, start=0.15, seconds=1.0):
    """How far a recording is from `key`, in cents, and how sure that is (the
    height of the peak of its autocorrelation, 0 to 1)."""
    hz = 440 * 2 ** ((key - 69) / 12)
    if key > 80:
        start, seconds = min(start, 0.05), min(seconds, 0.35)
    y = x[int(start * rate) : int((start + seconds) * rate)].mean(axis=1)
    if len(y) < rate * 0.1:
        return 0.0, 0.0
    y = y * np.hanning(len(y))
    size = 2 ** int(np.ceil(np.log2(len(y) * 2)))
    r = np.fft.irfft(np.abs(np.fft.rfft(y, size)) ** 2)
    w = np.hanning(len(y))
    r = r / np.maximum(np.fft.irfft(np.abs(np.fft.rfft(w, size)) ** 2), 1e-9)
    period = rate / hz
    # Over several periods, so that a hundredth of a sample does not matter.
    best, sure, many = 0.0, 0.0, 1
    limit = 0.3 * len(y)
    span = 0.045
    while True:
        middle = period * many * 2 ** (-best / 1200)
        low, high = int(middle * (1 - span)), int(np.ceil(middle * (1 + span)))
        if high + 2 > limit:
            break
        part = r[low : high + 1]
        k = int(np.argmax(part))
        if 0 < k < len(part) - 1:
            a, b, c = part[k - 1 : k + 2]
            at = low + k + 0.5 * (a - c) / (a - 2 * b + c + 1e-20)
        else:
            at = low + k
        found = 1200 * np.log2(period * many / at)
        if many > 1 and abs(found - best) > 40:
            break
        best, sure = found, float(part[k] / (r[0] + 1e-20))
        many *= 2
        span = max(0.002, span / 2)
    return best, sure


def loop(x, rate, start, shortest, longest, cross=0.08, search=0.1):
    """Loop a sound from about `start` seconds for `shortest` to `longest`
    seconds, where its two ends are most alike. What a loop loses in a second
    is evened out and returned, so that the player can take it away again.
    Returns the samples, the slices the loop starts and ends at, the loss in
    dB a second, and how alike the ends are."""
    n = int(cross * rate)
    first = max(int(start * rate), n + SLICE)
    last = len(x) - n
    if first + shortest * rate > last:
        raise ValueError("too short to loop")
    # The fall, from the level over the stretch the loop is taken from.
    step = int(0.05 * rate)
    stretch = x[first : min(last, first + int((longest + search) * rate))]
    levels = [
        10 * np.log10((stretch[i : i + step] ** 2).mean() + 1e-14)
        for i in range(0, len(stretch) - step, step)
    ]
    fall = -np.polyfit(np.arange(len(levels)) * 0.05, levels, 1)[0]
    fall = float(np.clip(fall, 0, 60)) if fall > 0.5 else 0.0
    at = (np.arange(len(x)) - first) / rate
    flat = x * (10 ** (np.clip(at, -cross - search, None) * fall / 20))[:, None].astype("float32")
    best = (-2, 0, 0)
    mono = flat.mean(axis=1) if flat.shape[1] == 1 else flat[:, 0] + 0.6 * flat[:, 1]
    for a in np.linspace(first, first + int(search * rate), 6).astype(int):
        a = a // SLICE * SLICE
        head = mono[a - n : a]
        low, high = a + int(shortest * rate), min(last, a + int(longest * rate))
        if high <= low:
            continue
        tail = mono[low - n : high]
        dot = signal.fftconvolve(tail, head[::-1], "valid")
        power = np.concatenate([[0], np.cumsum(tail.astype("float64") ** 2)])
        power = power[n:] - power[:-n]
        alike = dot / np.sqrt(np.maximum(power, 1e-12) * (head**2).sum() + 1e-12)
        ends = np.arange(low, low + len(alike))
        ok = (ends - a) % SLICE == 0
        # Of ends that are alike the longer loop tells less that it is one.
        score = np.where(ok, alike + 0.02 * (ends - low) / max(1, high - low), -2)
        k = int(np.argmax(score))
        if score[k] > best[0]:
            best = (float(score[k]), a, int(ends[k]), float(alike[k]))
    _, a, b, alike = best
    flat /= 10 ** ((a - first) / rate * fall / 20)
    out = flat[:b].copy()
    out[:a] = x[:a]
    # The seam: into what lies before the loop. Alike ends blend in a line,
    # unlike ones as loud as they were.
    t = np.linspace(0, 1, n)[:, None]
    r = max(0.0, alike)
    level = 1 / np.sqrt((1 - t) ** 2 + t**2 + 2 * r * t * (1 - t))
    out[b - n : b] = (out[b - n : b] * (1 - t) + flat[a - n : a] * t) * level
    return out.astype("float32"), a // SLICE, b // SLICE, fall, alike


class Pack:
    def __init__(self, name, credit):
        self.name, self.credit = name, credit
        self.samples, self.zones = [], []

    def sample(self, x, rate, loop=(0, 0), fall=0.0):
        """Add a recording, as loud as 16 bits can hold. Returns its number,
        and what it was turned up by, in dB."""
        # Most sounds are mostly low, and so is the noise of the coding then:
        # `lean` of each sample is taken off the next. Not of a cymbal.
        x = np.asarray(x, "float64")
        lean = 80 if (np.diff(x, axis=0) ** 2).sum() < 0.25 * (x**2).sum() else 0
        x = x - lean / 100 * np.vstack([np.zeros((1, x.shape[1])), x[:-1]])
        up = 0.89 / float(np.abs(x).max())
        self.samples.append((np.asarray(x * up, "float32"), rate, loop, fall, lean))
        return len(self.samples) - 1, 20 * np.log10(up)

    def zone(self, sample, keys, velocities=(1, 127), root=60.0, gain=(0.0, 0.0), turn=(0, 1),
             group=0, cuts=0, release=0.3, fall=0.0, after=False, track=100, pan=0, once=False):
        """Play `sample` for these keys and velocities, `gain` dB at the
        softest and at the hardest of them. `root` is the key it sounds at."""
        self.zones.append(struct.pack(
            "<8B HhhhHh BBbB",
            keys[0], keys[1], velocities[0], velocities[1], turn[0], turn[1], group, cuts,
            sample, round(root * 100), round(gain[0] * 10), round(gain[1] * 10),
            min(65535, round(release * 1000)), round(fall * 100),
            int(after), track, pan, int(once)))

    def write(self, gain=0.0, folder=SOUNDS):
        """Encode everything and write the sound under the hash of its bytes."""
        with tempfile.TemporaryDirectory() as scratch:
            lines = []
            for i, (x, *_) in enumerate(self.samples):
                raw = f"{scratch}/{i}.raw"
                (np.clip(x, -1, 1) * 32767).round().astype("<i2").tofile(raw)
                lines.append(f"{x.shape[1]}\t{raw}\t{scratch}/{i}.oj")
            Path(f"{scratch}/list").write_text("\n".join(lines))
            subprocess.run([os.environ["OJ_ENCODE"], f"{scratch}/list"], check=True)
            coded = [Path(f"{scratch}/{i}.oj").read_bytes() for i in range(len(self.samples))]
        credit = whole_credit = f"{self.name}\n{self.credit}".encode()
        credit += b"\0" * (-len(credit) % 8)
        zones = 48 + len(credit)
        samples = zones + 24 * len(self.zones)
        data = samples + 24 * len(self.samples)
        table = b""
        for (x, rate, loop, fall, lean), c in zip(self.samples, coded):
            table += struct.pack("<5IBBH", data, len(x), loop[0], loop[1], rate,
                                 x.shape[1], lean, round(fall * 100))
            data += len(c)
        body = b"".join([credit, *self.zones, table, *coded])
        head = struct.pack("<8s4I", b"OJSOUND1", zones, len(self.zones), samples, len(self.samples))
        head += hashlib.sha256(body).digest()[:8] + struct.pack("<hHII", round(gain * 10), 0, 48, len(whole_credit))
        head += b"\0" * (48 - len(head))
        whole = head + body
        name = hashlib.sha256(whole).hexdigest()
        folder = Path(folder)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_bytes(whole)
        seconds = sum(len(s[0]) / s[1] for s in self.samples)
        print(f"{self.name}: {len(self.samples)} recordings, {seconds:.0f} s, {len(whole) / 1e6:.1f} MB, {name}")
        return name


def curve(velocity, power=1.8):
    """How loud a hit is, in dB under the hardest."""
    return power * 20 * np.log10((velocity + 6) / 133)


def layers(count, low=1, ends=None):
    """Velocity ranges: `count` even ones, or up to each of `ends`."""
    ends = ends or [round(127 * (i + 1) / count) for i in range(count)]
    starts = [low] + [e + 1 for e in ends[:-1]]
    return list(zip(starts, ends))


def spans(roots, low, high):
    """The keys each root plays: up to half way to its neighbours."""
    roots = sorted(roots)
    edges = [low] + [(a + b) // 2 + 1 for a, b in zip(roots, roots[1:])] + [high + 1]
    return {r: (edges[i], edges[i + 1] - 1) for i, r in enumerate(roots)}


def smooth(keys, values, degree=2):
    """The even line through values that differ from key to key."""
    keys = np.asarray(keys, "float64")
    fit = np.polyfit(keys, values, min(degree, len(set(keys)) - 1))
    return lambda key: float(np.polyval(fit, key))


def each(f, things):
    with ThreadPoolExecutor(os.cpu_count()) as pool:
        return list(pool.map(f, things))
