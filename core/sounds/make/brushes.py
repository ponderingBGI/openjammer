"""Drum kit played with brushes: Swirly Drums, the two microphones of a drum
mixed. `brushes.py <folder of the recordings>`."""

import sys

from tuned import *

KIT = Path(sys.argv[1]) / "Samples"
RATE = 44100
pk = Pack("brushes", "Swirly Drums by Karoryfer Samples (D. Smolken), CC0. Changed: microphones mixed, cut, evened out.")

def hits(folder, name, mics=("",), count=5, turns=3, wet=()):
    found = {}
    for p in (KIT / folder).glob("*.wav"):
        m = re.fullmatch(rf"{name}_(?:vl|dl)(\d+)_rr(\d+){mics[0]}", p.stem)
        if m and p.stat().st_size > 1000: found.setdefault(int(m[1]), []).append((int(m[2]), p))
    layers_ = sorted(found)
    pick = [layers_[i] for i in sorted(set(np.linspace(0, len(layers_) - 1, min(count, len(layers_))).round().astype(int)))]
    out = []
    for v in pick:
        row = []
        for _, p in sorted(found[v])[:turns]:
            total = None
            for mic, db in zip(mics, (0, -6)):
                q = p.with_name(p.name.replace(mics[0] + ".wav", mic + ".wav"))
                if not q.exists() or q.stat().st_size < 1000: continue
                x, r = load(q); x = resample(x, r, RATE) * 10 ** (db / 20)
                if x.shape[1] == 1: x = np.repeat(x, 2, axis=1)
                if total is None: total = x
                else:
                    n = max(len(total), len(x)); t = np.zeros((n, 2), "float32"); t[:len(total)] += total; t[:len(x)] += x; total = t
            row.append(total)
        out.append(row)
    return out

def piece(keys, rows, seconds, db, bells=(), power=1.4, group=0, cuts=0, press=0, under=30, tunes=None, end=0.12):
    ready = []
    for row in rows:
        made = [quiet_end(fade(begin(pressed(shaped(x, RATE, bells), press), RATE, under=under, before=0.0004)[: int(seconds * RATE)], RATE, end), RATE, 58) for x in row]
        ready.append((made, [loudness(x, RATE, 0.1, 0.5) for x in made]))
    for (made, louds), (soft, hard) in zip(ready, layers(len(ready))):
        for n, (x, loud) in enumerate(zip(made, louds)):
            number, up = pk.sample(x, RATE)
            gain = [db - loud - up + 0.3 * (loud - np.mean(louds)) + curve(v, power) for v in (soft, hard)]
            for key in keys:
                pk.zone(number, (key, key), (soft, hard), key - (tunes or {}).get(key, 0), gain, (n, len(made)), group, cuts, release=0.3, once=True)
    print(keys, [len(m) for m, _ in ready], round(max(len(x) for m, _ in ready for x in m) / RATE, 1), "s")

air = [(350, -3, 0.7), (9000, 1.5, 0.7)]
piece([35, 36], hits("marching_kick", "marching_kick", ("_beater", "_reso"), 6, 3), 1.0, -4, [(68, 3, 1.0), (330, -4, 0.9), (3000, 2, 0.8)], press=3)
piece([38], hits("snare_main", "snare_hit", ("_top", "_btm"), 6, 4), 0.9, -9, [(200, 2, 1), (5200, 1, 0.7)], press=4)
piece([39], hits("snare_edge", "snare_edge", ("_top", "_btm"), 5, 4), 0.9, -9, [(200, 2, 1)], press=4)
piece([37, 40], hits("snare_stir", "stir", ("",), 4, 4), 1.4, -17, [(5000, 1, 0.7)], under=26, end=0.35)
piece([42, 22], hits("hat_tight", "hh_tight", ("",), 6, 4), 0.6, -20, air, group=1, cuts=1)
piece([44], hits("hat_foot", "hh_foot", ("",), 4, 3), 0.6, -23, air, group=1, cuts=1)
piece([46, 26], hits("hat_open", "hh_open", ("",), 4, 3), 2.0, -18, air, group=1, cuts=1, end=0.9)
piece([41, 43], hits("tom_floor", "tom_floor", ("",), 5, 3), 1.6, -9, [(90, 2, 0.9), (420, -3, 1.0)], tunes={41: -3}, press=3, end=0.4)
piece([45, 47], hits("tom_mlow", "tom_mlow", ("",), 5, 3), 1.5, -9, [(420, -3, 1.0)], tunes={47: 2}, press=3, end=0.4)
piece([48, 50], hits("tom_vhi", "tom_vhi", ("",), 5, 3), 1.4, -9, [(420, -2, 1.0)], tunes={50: 3}, press=3, end=0.4)
piece([51, 59], hits("ride", "ride", ("",), 5, 3), 2.6, -22, air, end=1.4)
piece([49, 57], hits("crash", "crash", ("",), 4, 2), 3.6, -15, air, tunes={57: 2}, end=1.8)
pk.write(gain=-5)
