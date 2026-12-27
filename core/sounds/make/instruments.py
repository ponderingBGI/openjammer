"""Every instrument but the grand piano and the drums. `instruments.py <folder
of the recordings> [name ...]` builds them all or those named."""

import io
import re
import sys
import zipfile

from tuned import *

HOME = Path(sys.argv[1])
LIBRARY = HOME / "src/vcsl/VCSL-1.2.2-RC"
SFZ = HOME.parent / "sfzinstruments"
CHANGED = " Changed: cut, looped, evened out."
VSCO = "VSCO 2 Community Edition by Versilian Studios, CC0."
VCSL = "Versilian Community Sample Library, CC0."
KARO = "by Karoryfer Samples (D. Smolken), CC0."


def files(folder, pattern, layer_names=None, only=None):
    """Takes from files whose names tell key, layer and turn, as the groups
    `key`, `layer` and `turn` of `pattern`."""
    out = []
    for path in sorted(Path(folder).rglob("*")):
        m = re.fullmatch(pattern, path.name)
        if m:
            out.append(named(m, path, layer_names))
    return tidy(out, only)


def xrni(name, pattern, layer_names=None, only=None):
    """The same, from an instrument of VSCO 2: a zip of FLAC files."""
    out = []
    with zipfile.ZipFile(HOME / f"src/vsco/{name}.xrni") as z:
        for entry in z.namelist():
            m = re.search(rf"\((?:{pattern})\)\.flac$", entry)
            if m:
                x, rate = soundfile.read(io.BytesIO(z.read(entry)), dtype="float32", always_2d=True)
                out.append(named(m, (x, rate), layer_names))
    return tidy(out, only)


def named(m, source, layer_names):
    g = m.groupdict()
    layer = g.get("layer") or "1"
    layer = layer_names.index(layer) if layer_names else int(layer)
    return key_of(g["key"]), layer, int(g.get("turn") or 1), source


def tidy(takes, only=None):
    """Layers counted from 0 without gaps, and no more than `only` turns."""
    if not takes:
        raise SystemExit("no recordings found")
    order = {layer: i for i, layer in enumerate(sorted({t[1] for t in takes}))}
    takes = sorted(((k, order[l], n, s) for k, l, n, s in takes), key=lambda t: t[:3])
    if only is None:
        return takes
    seen, out = {}, []
    for t in takes:
        seen[t[:2]] = seen.get(t[:2], 0) + 1
        if seen[t[:2]] <= only:
            out.append(t)
    return out


def pick(takes, layers=None, keys=None):
    out = [t for t in takes if (layers is None or t[1] in layers) and (keys is None or keys(t[0]))]
    order = {layer: i for i, layer in enumerate(sorted({t[1] for t in out}))}
    return [(k, order[l], n, s) for k, l, n, s in out]


NOTE = r"(?P<key>[A-Ga-g][#sb]?-?\d)"
MADE = {}


def instrument(f):
    MADE[f.__name__] = f
    return f


@instrument
def wurlitzer():
    takes = []
    names = ["pp", "mp", "f", "ff"]
    folder = SFZ / "gregsullivan.e-pianos/Wurlitzer EP200/Samples"
    return tuned("wurlitzer", "Wurlitzer EP200 by Greg Sullivan, CC BY 3.0, https://creativecommons.org/licenses/by/3.0/" + CHANGED,
                 files(folder, NOTE + r"(?P<layer>pp|mp|f|ff)\.flac", names), ends=[50, 80, 106, 127], low=28, high=103,
                 loop_at=(3.0, 1.4), release=0.18, mono=True)


@instrument
def cp80():
    names = ["PP", "MP", "F", "FF"]
    folder = SFZ / "gregsullivan.e-pianos/CP80/Samples"
    return tuned("cp80", "Yamaha CP80 by Greg Sullivan, CC BY 3.0, https://creativecommons.org/licenses/by/3.0/" + CHANGED,
                 files(folder, r"\d+-" + NOTE + r"-(?P<layer>PP|MP|F|FF)\.flac", names), ends=[45, 78, 106, 127], low=21, high=108,
                 loop_at=(3.0, 1.2), release=0.25, mono=True)


@instrument
def bass():
    names = ["pp", "p", "f", "ff"]
    folder = SFZ / "karoryfer.growlybass"
    return tuned("bass", "Growlybass " + KARO + CHANGED,
                 files(folder / "sustain", NOTE + r"_(?P<layer>pp|p|f|ff)_rr(?P<turn>\d)\.wav", names, 2),
                 ends=[45, 80, 110, 127], loop_at=(1.7, 1.0), release=0.12, low=23, high=72, mono=True,
                 bells=[(90, 2, 0.8), (700, -2, 0.9), (2600, 2, 0.8)], cut=(28, 9000), power=1.3, press=6, loudest=-17)


@instrument
def upright():
    folder = SFZ / "karoryfer.meatbass/Samples/pizz"
    return tuned("upright", "Meatbass " + KARO + CHANGED,
                 files(folder, NOTE + r"_vl(?P<layer>\d)_rr(?P<turn>\d)\.wav", None, 2),
                 loop_at=(1.7, 1.0), release=0.15, low=23, high=67, mono=True, cut=(30, 0), power=1.3, press=4, loudest=-17)


@instrument
def guitar():
    names = ["p", "mp", "mf", "f"]
    folder = SFZ / "karoryfer.emilyguitar"
    # Recorded straight from the guitar: the cuts and bells are its amplifier.
    return tuned("guitar", "Emilyguitar " + KARO + CHANGED,
                 files(folder / "notes", NOTE + r"_(?P<layer>p|mp|mf|f)_rr(?P<turn>\d)\.wav", names, 2),
                 loop_at=(1.8, 1.0), release=0.12, low=36, high=90, mono=True,
                 bells=[(130, 2, 0.8), (450, -3, 0.8), (2600, 6, 0.7)], cut=(75, 5200), press=8, loudest=-18)


@instrument
def steel():
    folder = SFZ / "karoryfer.shinyguitar/Samples/acoustic"
    return tuned("steel", "Shinyguitar " + KARO + CHANGED,
                 files(folder, NOTE + r"_vl(?P<layer>\d)_rr(?P<turn>\d)_1\.wav", None, 2),
                 loop_at=(1.9, 1.1), release=0.15, low=38, high=90, mono=True, cut=(70, 0), press=6)


@instrument
def nylon():
    return tuned("nylon", "Spanish Classical Guitar, FreePats project, CC0." + CHANGED,
                 files(HOME / "src/nylon", NOTE + r"\.flac"), loop_at=(2.6, 1.2), release=0.15, low=38, high=90, cut=(65, 0), under=18)


@instrument
def strings():
    v = r"_v(?P<layer>\d)(?:_\w+)?"
    parts = [
        ("ContrabassSusVB", rf"bkctbss_susvib_{NOTE}{v}", 1, lambda k: k < 36),
        ("CelloEnsSusVib", rf"susvib_{NOTE}{v}", 0, lambda k: 36 <= k < 55),
        ("ViolaEnsSusVib", rf"violaens_susvib_{NOTE}{v}", 0, lambda k: 55 <= k < 67),
        ("ViolinEnsSusVib", rf"vlnens_susvib_{NOTE}{v}", 0, lambda k: k >= 67),
    ]
    takes = []
    for name, pattern, _, keys in parts:
        its = xrni(name, pattern)
        votes = [octave(x, r, k) for k, _, _, (x, r) in its]
        up = 12 * max(set(votes), key=votes.count)
        its = [(k + up, l, n, s) for k, l, n, s in its]
        most = max(t[1] for t in its)
        its = pick([t for t in its if t[1] in (0, most)], None, keys)
        print("  ", name, up, sorted({t[0] for t in its}))
        takes += [(k, l, 1, s) for k, l, _, s in its]
    return tuned("strings", VSCO + CHANGED, takes, held=True, octaves=0, loop_at=(1.2, 1.2), span=(1.5, 4.5), cross=0.25,
                 release=0.45, under=22, low=26, high=100, loudest=-17, ends=[80, 127], attack=0.03, power=1.4, lean=0.25)


@instrument
def pizzicato():
    v = r"_v(?P<layer>\d)_rr(?P<turn>\d)"
    parts = [
        ("ContrabassPizz", rf"bkctbss_pizz_{NOTE}{v}", lambda k: k < 36),
        ("CelloEnsPizz", rf"pizzt_{NOTE}{v}", lambda k: 36 <= k < 55),
        ("ViolaEnsPizz", rf"violaens_pizz_{NOTE}{v}", lambda k: 55 <= k < 67),
        ("ViolinEnsPizz", rf"vlnens_pizz_{NOTE}{v}", lambda k: k >= 67),
    ]
    takes = []
    for name, pattern, keys in parts:
        its = xrni(name, pattern)
        votes = [octave(x, r, k) for k, _, _, (x, r) in its]
        up = 12 * max(set(votes), key=votes.count)
        its = [(k + up, l, n, s) for k, l, n, s in its]
        most = max(t[1] for t in its)
        takes += pick([t for t in its if t[1] in (0, most)], None, keys)
        print("  ", name, up)
    return tuned("pizzicato", VSCO + CHANGED, takes, once=True, octaves=0, seconds=1.6, low=26, high=100, under=28, loudest=-14)


@instrument
def brass():
    v = r"_v(?P<layer>\d)(?:_\w+)?"
    parts = [
        ("TubaSus", rf"tuba3_sus_{NOTE}{v}", lambda k: k < 38),
        ("TromboneSus", rf"tenortbn_sus_{NOTE}{v}", lambda k: 38 <= k < 58),
        ("TrumpetSus", rf"sum_shtrumpet_sus_{NOTE}{v}", lambda k: k >= 58),
    ]
    takes = []
    for name, pattern, keys in parts:
        its = xrni(name, pattern)
        votes = [octave(x, r, k) for k, _, _, (x, r) in its]
        up = 12 * max(set(votes), key=votes.count)
        its = [(k + up, l, n, s) for k, l, n, s in its]
        most = max(t[1] for t in its)
        its = pick([t for t in its if t[1] in (0, most)], None, keys)
        print("  ", name, up, sorted({t[0] for t in its}))
        takes += [(k, l, 1, s) for k, l, _, s in its]
    return tuned("brass", VSCO + CHANGED, takes, held=True, octaves=0, loop_at=(0.9, 0.9), span=(0.6, 2.2), cross=0.12,
                 release=0.2, under=24, low=28, high=90, loudest=-17, ends=[88, 127], power=1.5, lean=0.25)


def alone(name, credit, takes, **more):
    """One player who holds a note."""
    more = dict(held=True, side=0.5, loop_at=(1.0, 0.9), span=(0.7, 2.5), cross=0.12, release=0.16, under=18, attack=0.003, loudest=-16, power=1.4, lean=0.25) | more
    return tuned(name, credit + CHANGED, takes, **more)


@instrument
def trumpet():
    return alone("trumpet", VSCO, xrni("TrumpetSusVib", rf"sum_shtrumpet_susvib_{NOTE}_v(?P<layer>\d)_rr\d"), mono=True)


@instrument
def horn():
    takes = pick(xrni("FHornSus", rf"mohorn_sus_{NOTE}_v(?P<layer>\d)_\d", None, 1), (0, 1, 2))
    return alone("horn", VSCO, takes, mono=True)


@instrument
def flute():
    return alone("flute", VSCO, xrni("FluteSusVib", rf"ldflute_susvib_{NOTE}_v1_(?P<turn>\d)", None, 1), low=57, high=98)


@instrument
def oboe():
    return alone("oboe", VSCO, xrni("OboeSusVib", rf"oboe_vib_{NOTE}_v(?P<layer>\d)_main"))


@instrument
def clarinet():
    return alone("clarinet", VSCO, [t for t in xrni("ClarinetSus", rf"dcclar_suslong_{NOTE}_v(?P<layer>\d)_rr1_sum") if t[0] != 78], high=93)


@instrument
def sax():
    folder = LIBRARY / "Aerophones/Reed Aerophones/Tenor Saxophone"
    return alone("sax", VCSL, files(folder, rf"BrettTenor_Vib_Main_{NOTE}_var(?P<turn>\d)\.wav", None, 1))


@instrument
def violin():
    return alone("violin", VSCO, xrni("SViolinVib", rf"llvln_arcovib_{NOTE}_(?P<layer>p|f)", ["p", "f"]), mono=True,
                 span=(0.8, 3.0), cross=0.2, high=100)


@instrument
def cello():
    names = ["p", "mp", "mf", "f"]
    takes = []
    # Each note twice: the bow going down, and going up.
    for path in sorted((SFZ / "karoryfer-bigcat.cello/Samples/sus").glob("*.wav")):
        note, layer, bow = path.stem.split("_")
        takes.append((key_of(note), names.index(layer), "dg".index(bow), path))
    return tuned("cello", "Karoryfer x bigcat cello, played by Kamila Borowiak, CC0." + CHANGED, sorted(takes, key=lambda t: t[:3]),
                 held=True, side=0.7, loop_at=(1.3, 1.0), span=(1.0, 3.2), cross=0.25, release=0.22, under=24, attack=0.004,
                 loudest=-16, power=1.4, lean=0.3, ends=[52, 80, 106, 127], cut=(45, 0))


@instrument
def pipes():
    folder = LIBRARY / "Aerophones/Edge-blown Aerophones/Pipe Organ"
    return alone("pipes", VCSL, files(folder, rf"Rode_Man3Open_{NOTE}(?:_rr1)?\.wav"), power=0.0, release=0.9, loop_at=(1.5, 1.2),
                 span=(0.8, 3.0), low=24, high=100, cross=0.2, loudest=-20)


@instrument
def harp():
    return tuned("harp", "Concert Harp, FreePats project, CC0." + CHANGED,
                 files(HOME / "src/harp", NOTE + r"_(?P<layer>mf|f)\d\.flac", ["mf", "f"]), loop_at=(3.0, 1.0), release=1.2,
                 seconds=5, ends=[90, 127], low=23, high=104)


@instrument
def vibraphone():
    folder = LIBRARY / "Idiophones/Struck Idiophones/Vibraphone"
    return tuned("vibraphone", VCSL + CHANGED, files(folder, rf"Vibes_soft_{NOTE}_v(?P<layer>\d)_rr1_Main\.wav"),
                 loop_at=(2.6, 1.6), release=0.35, low=48, high=96, fall=(3, 6))


@instrument
def marimba():
    folder = LIBRARY / "Idiophones/Struck Idiophones/Marimba"
    return tuned("marimba", VCSL + CHANGED, files(folder, rf"Marimba_hit_Outrigger_{NOTE}_(?P<layer>soft|med|loud)_01\.wav", ["soft", "med", "loud"]),
                 once=True, seconds=2.2, low=36, high=96, loudest=-13)


@instrument
def glockenspiel():
    folder = LIBRARY / "Idiophones/Struck Idiophones/Glockenspiel"
    return tuned("glockenspiel", VCSL + CHANGED, files(folder, rf"glock_(?P<layer>soft|medium|loud)_{NOTE}_\d+\.wav", ["soft", "medium", "loud"], 1),
                 once=True, seconds=2.5, loudest=-13, tune=False, off=dict.fromkeys(range(128), 12.0), octaves=1)


@instrument
def bells():
    folder = LIBRARY / "Idiophones/Struck Idiophones/Tubular Bells 1"
    return tuned("bells", VCSL + CHANGED, files(folder, rf"chimes_{NOTE}_(?P<layer>pp|p|f|ff|fff)_rr\d\.wav", ["pp", "p", "f", "ff", "fff"]),
                 once=True, seconds=4, tune=False, octaves=1, ends=[60, 80, 90, 100, 127])


@instrument
def harpsichord():
    folder = LIBRARY / "Chordophones/Zithers/Harpsichord, French"
    return tuned("harpsichord", VCSL + CHANGED, files(folder, rf"Harpsi2_Normal_{NOTE}_rr(?P<turn>\d)_Main\.wav", None, 1),
                 loop_at=(2.2, 1.2), release=0.12, power=0.35, loudest=-19)


@instrument
def kalimba():
    folder = LIBRARY / "Idiophones/Plucked Idiophones/Kalimba, Kenya"
    return tuned("kalimba", VCSL + CHANGED, files(folder, rf"\w+?_{NOTE}_k\d+_vl(?P<layer>\d)_rr\d\.wav", None, 1), once=True, seconds=2.5,
                 low=48, high=96, loudest=-12)


@instrument
def harmonica():
    folder = LIBRARY / "Aerophones/Free Aerophones/Harmonica-Hohner-Super64"
    return alone("harmonica", VCSL, files(folder, rf"Hohner-Super64_Normal _{NOTE}\.wav"), mono=True)


if __name__ == "__main__":
    for name in sys.argv[2:] or MADE:
        print(name)
        MADE[name]()
