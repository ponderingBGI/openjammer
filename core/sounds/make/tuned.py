"""Puts the recordings of an instrument with keys, strings or breath together:
one loudness from end to end, in tune, looped where a note is held."""

from collections import defaultdict

from pack import *


def shaped(x, rate, bells=(), low=0, high=0):
    """Bells of (Hz, dB, width), and a cut below `low` and above `high`."""
    for hz, db, q in bells:
        a, w = 10 ** (db / 40), 2 * np.pi * hz / rate
        al, c = np.sin(w) / (2 * q), np.cos(w)
        d = 1 + al / a
        x = signal.lfilter([(1 + al * a) / d, -2 * c / d, (1 - al * a) / d], [1, -2 * c / d, (1 - al / a) / d], x, axis=0)
    if low:
        x = signal.sosfilt(signal.butter(2, low, "highpass", fs=rate, output="sos"), x, axis=0)
    if high:
        x = signal.sosfilt(signal.butter(2, high, "lowpass", fs=rate, output="sos"), x, axis=0)
    return x.astype("float32")


def octave(x, rate, key):
    """The octaves a recording is above the key its name says: names count
    them from different ones. The shortest time after which it repeats."""
    y = x[int(0.15 * rate) : int(0.9 * rate)].mean(axis=1)
    y = signal.sosfilt(signal.butter(2, [40, 5000], "bandpass", fs=rate, output="sos"), y)
    r = np.fft.irfft(np.abs(np.fft.rfft(y, 2 * len(y))) ** 2)
    found = {}
    for up in (3, 2, 1, 0, -1, -2):
        period = rate / (440 * 2 ** ((key + 12 * up - 69) / 12))
        a, b = int(period * 0.955), int(np.ceil(period * 1.045)) + 1
        found[up] = r[a:b].max() / r[0] if a > 2 else 0
    best = max(found.values())
    return next(up for up, v in found.items() if v > 0.85 * best)


def tuned(name, credit, takes, *, held=False, loop_at=(3.0, 2.0), span=(0.5, 1.3), cross=0.08,
          seconds=6.0, low=None, high=None, ends=None, power=1.8, degree=2, release=0.3, under=36,
          loudest=-16.0, mono=False, side=1.0, bells=(), cut=(0, 0), octaves=None, fall=(3, 9),
          tune=True, after=(), after_db=-30.0, once=False, rate=44100, off=None, attack=0.0, press=0, lean=0.5):
    """`takes` are (key, layer from the softest, turn, path or samples and
    rate). `loop_at` is when loops start, for the lowest and highest key;
    without `held` a loop dies away by at least `fall` dB a second. `lean` is
    how much of the instrument's own unevenness from low to high stays."""
    low_key, high_key = min(t[0] for t in takes), max(t[0] for t in takes)

    def ready(take):
        key, layer, turn, source = take
        x, r = source if isinstance(source, tuple) else load(source)
        x = shaped(resample(x, r, rate), rate, bells, *cut)
        if mono and x.shape[1] == 2:
            x = x.mean(axis=1, keepdims=True)
        elif x.shape[1] == 2 and side != 1.0:
            m, s = x.mean(axis=1), (x[:, 0] - x[:, 1]) / 2 * side
            x = np.stack([m + s, m - s], axis=1)
        x = pressed(begin(x, rate, under=under, look=1.0), press)
        if attack:
            n = int(attack * rate)
            x[:n] *= np.sin(np.linspace(0, np.pi / 2, n))[:, None] ** 2
        return x

    whole = each(ready, takes)
    if octaves is None:
        votes = [octave(x, rate, t[0]) for x, t in zip(whole, takes)]
        octaves = max(set(votes), key=votes.count)
        print(f"  octaves {octaves:+d} ({votes.count(octaves)} of {len(votes)} agree)")
    keys = sorted({t[0] + 12 * octaves for t in takes})
    low, high = low if low is not None else keys[0] - 3, high if high is not None else keys[-1] + 3

    def finish(job):
        x, take = job
        key = take[0] + 12 * octaves
        cents, sure = cents_off(x, rate, key) if tune else (0.0, 0.0)
        loud = loudness(x, rate, 0.4 if not once else 0.15, 2.0 if held else 1.0)
        at = float(np.interp(key, [keys[0], keys[-1]], loop_at))
        seam, lost, alike = (0, 0), 0.0, None
        if not once:
            try:
                room = len(x) / rate - at - cross - 0.12
                y, a, b, lost, alike = loop(x, rate, min(at, len(x) / rate - span[0] - 2 * cross - 0.12), span[0],
                                            max(span[0] + 0.05, min(span[1], room)), cross)
                if held or alike > 0.6:
                    x, seam = y, (a, b)
                    lost = 0.0 if held else max(lost, float(np.interp(key, [keys[0], keys[-1]], fall)))
                else:
                    lost = 0.0
            except ValueError:
                pass
        if not seam[1]:
            x = quiet_end(x[: int(seconds * rate)], rate, 60, min(0.4, len(x) / rate / 4))
        return dict(key=key, layer=take[1], turn=take[2], x=x, seam=seam, fall=lost, cents=cents, sure=sure, loud=loud, alike=alike)

    done = each(finish, list(zip(whole, takes)))
    pack = Pack(name, credit)
    layer_count = max(t["layer"] for t in done) + 1
    ends = ends or [e for _, e in layers(layer_count)]
    top = [t for t in done if t["layer"] == layer_count - 1]
    even = smooth([t["key"] for t in top], [t["loud"] for t in top], degree if len(top) > 4 else 1)
    middle = even(sorted(keys)[len(keys) // 2])
    by_key = defaultdict(lambda: defaultdict(list))
    for t in done:
        by_key[t["key"]][t["layer"]].append(t)
    where = spans(keys, low, high)
    strange = []
    for key in keys:
        soft = 1
        have = sorted(by_key[key])
        its = [t for layer in by_key[key].values() for t in layer]
        sure = [t["cents"] for t in its if t["sure"] > 0.4 and abs(t["cents"]) < 45]
        pitch = float(np.median(sure)) if sure else (off or {}).get(key, 0.0)
        for layer in have:
            hard = 127 if layer == have[-1] else ends[layer]
            turns = by_key[key][layer]
            for n, t in enumerate(turns):
                own = t["cents"] if t["sure"] > 0.7 and abs(t["cents"]) < 45 else pitch
                if tune and t["sure"] < 0.5:
                    strange.append((key, layer, round(t["cents"]), round(t["sure"], 2)))
                number, up = pack.sample(t["x"], rate, t["seam"], t["fall"])
                base = lean * (even(key) - middle) - t["loud"] - up
                gain = [base + curve(v, power) for v in (soft, hard)]
                pack.zone(number, where[key], (soft, hard), key + own / 100, gain, (n, len(turns)),
                          release=release(key) if callable(release) else release, once=once)
            soft = hard + 1
    # What is heard as a key goes up.
    ups = defaultdict(list)
    for key, source in after:
        ups[key + 12 * octaves].append(source)
    if ups:
        for key, (a, b) in spans(sorted(ups), low, high).items():
            for n, source in enumerate(ups[key]):
                x, r = load(source)
                x = resample(shaped(x, r, bells, *cut), r, rate)
                x = x.mean(axis=1, keepdims=True) if mono else x
                x = quiet_end(begin(x, rate, under=20)[: int(0.4 * rate)], rate, 40, 0.08)
                number, up = pack.sample(x, rate)
                base = after_db - loudness(x, rate, 0.1) - up
                pack.zone(number, (a, b), (1, 127), key, (base - 8, base), (n, len(ups[key])), after=True, fall=2, once=True)
    looped = [t for t in done if t["seam"][1]]
    worst = sorted(looped, key=lambda t: t["alike"])[:3]
    print(f"  {len(keys)} keys {keys[0]} to {keys[-1]}, {layer_count} layers, {len(looped)} of {len(done)} looped, least alike",
          [(t["key"], round(t["alike"], 2)) for t in worst], "off by", round(float(np.median([t["cents"] for t in done]))), "cents",
          f"pitch unsure: {strange[:4]}" if strange else "")
    return pack.write(gain=loudest)
