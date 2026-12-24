"""Drum kit: Virtuosity Drums, all of its microphones mixed, with the claps of
the Versilian Community Sample Library."""

import re
import sys

from pack import *

KIT, VCSL = Path(sys.argv[1]) / "Samples", Path(sys.argv[2])
CREDIT = "Virtuosity Drums by Versilian Studios and Karoryfer Samples, CC0; claps from the Versilian Community Sample Library, CC0. Changed: microphones mixed, cut, evened out."
RATE = 44100


def shaped(x, *bells):
    """Bells of (Hz, dB, width), a gentle hand on the desk."""
    for hz, db, q in bells:
        a, w = 10 ** (db / 40), 2 * np.pi * hz / RATE
        al, c = np.sin(w) / (2 * q), np.cos(w)
        b = np.array([1 + al * a, -2 * c, 1 - al * a])
        d = np.array([1 + al / a, -2 * c, 1 - al / a])
        x = signal.lfilter(b / d[0], d / d[0], x, axis=0)
    return x.astype("float32")


def mixed(take, desk):
    """One take through the desk: (folder, prefix, gain in dB) for each
    microphone. They ran together, so they start together."""
    out = np.zeros((0, 2), "float32")
    for mic, db in desk.items():
        folder, name = take
        path = KIT / mic / folder / f"{mic}_{name}.flac"
        if not path.exists():
            continue
        x, rate = load(path)
        x = resample(x, rate, RATE) * 10 ** (db / 20)
        if len(x) > len(out):
            out = np.vstack([out, np.zeros((len(x) - len(out), 2), "float32")])
        out[: len(x)] += x
    return out


SHELLS = {"oh": 0, "kickmic": -4, "snaremic": -4, "mid": -8, "room": -7}
KICK = {"oh": -5, "kickmic": 1, "mid": -9, "room": -8}
METAL = {"oh": 0, "room": -10}


def takes(folder, name):
    """The takes of a hit, from the softest: lists that take turns."""
    found = {}
    for path in (KIT / "oh" / folder).glob(f"oh_{name}_*.flac"):
        m = re.fullmatch(rf"oh_({re.escape(name)}_(?:vl(\d+))?_?(?:rr(\d+))?)", path.stem)
        if m:
            found.setdefault(int(m[2] or 1), []).append((int(m[3] or 1), (folder, m[1])))
    return [[t for _, t in sorted(found[v])] for v in sorted(found)]


def grouped(singles, count, turns):
    """Hits that were each played once, from softest to hardest: `count`
    layers in which `turns` neighbours take turns."""
    singles = [t for layer in singles for t in layer]
    places = np.linspace(0, len(singles) - turns, count).round().astype(int)
    return [singles[p : p + turns] for p in places]


def main():
    pack = Pack("drums", CREDIT)

    def piece(keys, hits, desk, seconds, bells=(), db=-12.0, power=1.5, group=0, cuts=0, press=0, under=30, tunes=None, end=0.12, low=100):
        """Put a hit on its keys, at its hardest `db` loud. `tunes` moves it, in
        semitones, by key."""
        ready = []
        for layer in hits:
            made = [take if isinstance(take, np.ndarray) else mixed(take, desk) for take in layer]
            made = [quiet_end(fade(begin(pressed(shaped(x, *bells), press), RATE, under=under, before=0.0004)[: int(seconds * RATE)], RATE, end), RATE, 60) for x in made]
            ready.append((made, [loudness(x, RATE, 0.1, 0.4) for x in made]))
        ranges = layers(len(ready))
        for (made, louds), (soft, hard) in zip(ready, ranges):
            for n, (x, loud) in enumerate(zip(made, louds)):
                number, up = pack.sample(x, RATE)
                # Hits that take turns keep a little of what sets them apart.
                own = 0.3 * (loud - np.mean(louds))
                gain = [db - loud - up + own + curve(v, power) for v in (soft, hard)]
                for key in keys:
                    root = key - (tunes or {}).get(key, 0)
                    pack.zone(number, (key, key), (soft, hard), root, gain, (n, len(made)), group, cuts, release=0.3, once=True)
        print(f"{keys}: {[len(m) for m, _ in ready]} takes, {max(len(x) for m, _ in ready for x in m) / RATE:.1f} s")

    piece([35, 36], takes("kick", "kick_snon"), KICK, 0.9, [(62, 5, 1.0), (330, -5, 0.9), (3800, 5, 0.8)], db=-2, press=4)
    piece([38], grouped(takes("snare", "snare_center"), 7, 4), SHELLS, 1.0, [(190, 2.5, 1), (480, -3, 1.2), (5200, 3, 0.7)], db=-7, press=8)
    piece([40], grouped(takes("snare", "snare_rimshot"), 4, 3), SHELLS, 1.0, [(190, 2, 1), (5200, 2, 0.7)], db=-6, press=8)
    piece([37], grouped(takes("snare", "snare_crossstick"), 4, 3), SHELLS, 0.6, [(1800, 2, 1)], db=-14, press=6)
    low, high = {41: -4, 43: -1.5, 45: 1.5}, {47: -2, 48: 1, 50: 4}
    toms = [(90, 3, 0.9), (420, -4, 1.0), (4200, 3, 0.8)]
    piece(list(low), grouped(takes("ltom", "ltom_center"), 5, 3), SHELLS, 1.8, toms, db=-8, press=5, tunes=low, end=0.4)
    piece(list(high), grouped(takes("htom", "htom_center"), 5, 3), SHELLS, 1.5, toms, db=-8, press=5, tunes=high, end=0.4)
    air = [(350, -4, 0.7), (9000, 2.5, 0.7)]
    piece([42, 22], takes("hh", "hh_closed"), METAL, 0.6, air, db=-20, group=1, cuts=1)
    piece([44], takes("hh", "hh_pedal"), METAL, 0.6, air, db=-23, group=1, cuts=1)
    piece([46, 26], takes("hh", "hh_open"), METAL, 2.2, air, db=-17, group=1, cuts=1, end=1.0)
    crash, ride = takes("crash", "crash_crash"), takes("ride", "ride_ride")
    piece([49, 57], [l[:2] for l in crash], METAL, 3.6, air, db=-14, end=1.8, tunes={57: 2})
    piece([52], [l[:1] for l in takes("crash", "crash_sizzle")], METAL, 3.5, air, db=-13, end=1.5)
    piece([51], [l[:3] for l in ride], METAL, 2.4, air, db=-22, end=1.4)
    piece([59], [l[:1] for l in takes("flatride", "flatride_ride")], METAL, 2.5, air, db=-22, end=1.2)
    piece([53], [l[:2] for l in takes("ride", "ride_bell")], METAL, 2.4, air, db=-18, end=1.4)
    piece([55], [t[:2] for t in takes("hh", "hh_splash")], METAL, 1.8, air, db=-15, end=0.8)

    def hand(keys, names, seconds, db, tunes=None, turns=3):
        """Percussion: one list of files a layer."""
        folder = KIT / "perc" / "oh"
        hits = []
        for name in names:
            files = sorted(folder.glob(f"{name}_*"))[:turns]
            made = []
            for path in files:
                x, rate = load(path)
                x = resample(x, rate, RATE)
                made.append(x if x.shape[1] == 2 else np.repeat(x, 2, axis=1))
            hits.append(made)
        piece(keys, hits, {}, seconds, [], db, tunes=tunes, end=min(0.4, seconds / 3))

    hand([54], ["tambourine/Tamb1_Shake"], 0.6, -18)
    hand([56], [f"cowbell/Cowbell1_Normal_v{v}" for v in (1, 3)], 0.8, -14)
    hand([58], ["vibraslap/Vibraslap1_1_Hit_71_127"], 1.5, -17, turns=1)
    hand([60, 61], [f"bongoh/BongoH_Hit1_v{v}" for v in (1, 2, 3)], 0.6, -11, {61: -4})
    hand([62], ["conga/Conga_17_HitHM1_1_70", "conga/Conga_17_HitHM1_71_127"], 0.4, -13)
    hand([63], ["conga/Conga_22_HitN_1_50", "conga/Conga_22_HitN_101_127"], 0.9, -11)
    hand([64], ["tumba/Tumba_24_HitN_1_40", "tumba/Tumba_24_HitN_101_127"], 0.9, -11)
    hand([65], [f"timbales/timb13_vl{v}" for v in (1, 3, 5)], 1.0, -10)
    hand([66], [f"timbales/timb14_vl{v}" for v in (1, 2, 4)], 1.0, -10)
    hand([67], ["agogo/Agogo_High_v1", "agogo/Agogo_High_v3"], 0.8, -16)
    hand([68], ["agogo/Agogo_Low_v1", "agogo/Agogo_Low_v2"], 0.8, -16)
    hand([69], ["cabasa/Cabasa1_Rub_v1"], 0.5, -20)
    hand([70], ["shaker/LShaker_Shake1D"], 0.4, -20)
    hand([73], ["guiro/Guiro_Fast"], 0.5, -17)
    hand([74], ["guiro/Guiro_Med"], 0.9, -17)
    hand([75], ["claves/Claves1_Hit_v1", "claves/Claves1_Hit_v3"], 0.4, -16)
    hand([76], ["woodblock/woodblock_hi"], 0.4, -15)
    hand([77], ["woodblock/woodblock_lo"], 0.4, -15)
    hand([80, 81], ["triangle/Triangle1_Hit_v1", "triangle/Triangle1_Hit_v2"], 2.0, -20, turns=2)
    claps = []
    for path in sorted((VCSL / "Idiophones/Struck Idiophones/Claps").rglob("Clap_rr*.wav"))[:4]:
        x, rate = load(path)
        x = resample(x, rate, RATE)
        claps.append(x if x.shape[1] == 2 else np.repeat(x, 2, axis=1))
    piece([39], [claps], {}, 0.6, [(1200, 3, 0.8)], db=-11)
    pack.write(gain=-5)


main()
