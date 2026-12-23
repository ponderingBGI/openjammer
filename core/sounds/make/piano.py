"""Grand piano: the Salamander Grand Piano V3, a Yamaha C5."""

import re
import sys
from pathlib import Path

from pack import *

HOME = Path(sys.argv[1]) / "44.1khz16bit"
CREDIT = "Salamander Grand Piano V3 by Alexander Holm, CC BY 3.0, https://creativecommons.org/licenses/by/3.0/ Changed: fewer layers, cut, looped, evened out."
# Of its 16 layers, and how hard a key is hit up to which each plays.
LAYERS = {3: 36, 7: 60, 10: 82, 13: 106, 16: 127}
NAMES_OF = ["A0"] + [f"{n}{o}" for o in range(1, 8) for n in ("C", "D#", "F#", "A")] + ["C8"]


def take(job):
    name, layer = job
    key = key_of(name)
    x, rate = load(HOME / f"{name}v{layer}.wav")
    x = begin(x, rate, under=28)
    loud = loudness(x, rate)
    start = float(np.interp(key, [21, 45, 60, 84, 96], [3.2, 3.0, 2.7, 1.7, 1.3]))
    seam, fall, alike = (0, 0), 0.0, 1.0
    if key < 90:
        x, a, b, fall, alike = loop(x, rate, start, 0.5, 1.3)
        seam = (a, b)
    else:
        x = quiet_end(x[: int(2.5 * rate)], rate, 60)
    return dict(key=key, layer=layer, x=x, rate=rate, seam=seam, fall=fall, loud=loud, alike=alike)


def main():
    pack = Pack("piano", CREDIT)
    taken = each(take, [(n, l) for n in NAMES_OF for l in LAYERS])
    keys = sorted({t["key"] for t in taken})
    ranges = dict(zip(LAYERS, layers(0, ends=list(LAYERS.values()))))
    # How each key was tuned, as the retuned mapping that came with it says.
    mapping = (HOME.parent / "SalamanderGrandPianoV3Retuned.sfz").read_text()
    tune = {int(k): int(c) for k, c in re.findall(r"pitch_keycenter=(\d+) tune=(-?\d+)", mapping)}
    # Its low keys were left flatter than sounds right beside other instruments.
    for t in taken:
        # A loop that keeps still would sound on for ever.
        if t["seam"][1]:
            t["fall"] = max(t["fall"], float(np.interp(t["key"], [21, 60, 87], [2, 4, 9])))
    hard = [t for t in taken if t["layer"] == 10]
    even = smooth([t["key"] for t in hard], [t["loud"] for t in hard], 3)
    middle = even(60)
    for t in taken:
        n, up = pack.sample(t["x"], t["rate"], t["seam"], t["fall"])
        low, high = ranges[t["layer"]]
        # As loud as its key is among the others, and as the velocity says.
        base = 0.5 * (even(t["key"]) - middle) - t["loud"] - up
        gain = [base + curve(v) for v in (low, high)]
        release = float(np.interp(t["key"], [21, 60, 88, 89, 108], [0.55, 0.4, 0.3, 4, 4]))
        pack.zone(n, spans(keys, 21, 108)[t["key"]], (low, high), t["key"] - max(tune.get(t["key"], 0), -4 if t["key"] < 48 else -100) / 100, gain, release=release)
    for i in range(1, 89):
        x, rate = load(HOME / f"rel{i}.wav")
        x = quiet_end(begin(x, rate, under=20)[: int(0.5 * rate)], rate, 40, 0.1)
        x = resample(x, rate, 22050).mean(axis=1, keepdims=True)
        n, up = pack.sample(x, 22050)
        base = -loudness(x, 22050) - up - 34
        pack.zone(n, (20 + i, 20 + i), (1, 127), 20 + i, (base - 10, base), after=True, fall=1.5, once=True)
    pack.write(gain=-16)


main()
