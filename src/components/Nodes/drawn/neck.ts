/**
 * A guitar, a bass and what is bowed: strings over a neck, as the one who plays
 * it sees them, the lowest on top. A finger on the neck makes a string shorter, and only
 * the rest of it swings, by the same measures as on a real one. Over the neck of
 * a guitar the hand that strums chooses a chord too, and the fingers go there.
 */

import { folded, whiteUp, whitesFrom, type Body, type Grip } from './body';
import { HEIGHT, WIDTH, clamp, steps } from './drawing';
import { bent, box, disc, swept, type Shape } from './shapes';

const NUT = 12;
const BRIDGE = WIDTH - 12;
/** Where a string is held to sound so many semitones higher. */
const at = (fret: number) => BRIDGE - (BRIDGE - NUT) / 2 ** (fret / 12);
const fretAt = (x: number) => 12 * Math.log2((BRIDGE - NUT) / Math.max(1, BRIDGE - x));
/** The neck ends there, and what lies beyond is where it is plucked or bowed. */
const FRETS = 13;
const END = at(FRETS) + 3;

/** A bar chord goes along the neck as it is: only the finger that makes it minor or major moves. */
const [MINOR, MAJOR] = [[0, 2, 2, 0, 0, 0], [0, 2, 2, 1, 0, 0]] as const;
/** The chords that go together in C, from the open strings up the neck. */
const CHORDS = [
    { fret: 0, shape: MINOR, name: 'Em' }, { fret: 1, shape: MAJOR, name: 'F' }, { fret: 3, shape: MAJOR, name: 'G' }, { fret: 5, shape: MINOR, name: 'Am' },
    { fret: 8, shape: MAJOR, name: 'C' }, { fret: 10, shape: MINOR, name: 'Dm' },
] as const;

interface Neck {
    /** The open strings, from the lowest. */
    open: readonly number[];
    /** What lies under the strings: a round hole, two pickups, two holes like an f. */
    made: 'hole' | 'pickups' | 'fholes';
    /** Whether it has frets, whether chords are strummed on it, whether it is bowed. */
    frets?: boolean;
    chords?: boolean;
    bow?: boolean;
    tune: readonly number[];
}

/** A hole like an f, lying, turned round for the other one. */
const fHole = (x: number, y: number, way: 1 | -1) => `${disc(x - 15, y + 1.5 * way, 1.5)}M${x - 15} ${y}c3 ${-5 * way} 11 ${-4 * way} 15 0s12 ${5 * way} 15 0${disc(x + 15, y - 1.5 * way, 1.5)}`;

export function neckOf({ open, made, frets = false, chords = false, bow = false, tune }: Neck): Body {
    const count = open.length;
    const gap = Math.min(20, (HEIGHT - 24) / (count - 1));
    const top = (HEIGHT - gap * (count - 1)) / 2;
    const yOf = (tone: number) => top + gap * tone;
    /** The highest fret that is shown: on a neck without frets a finger goes on over the body. */
    const most = frets ? 22 : 26;
    const [low, high] = [open[0]!, open[count - 1]! + most];
    const board = box(NUT - 2, top - 8, END - NUT + 2, gap * (count - 1) + 16, 4);
    const middle = HEIGHT / 2;
    const wood: Shape[] = [
        ...(made === 'hole' ? [{ make: 'hole', d: disc(176, middle, 32) }, { make: 'groove', d: disc(176, middle, 38) }] : []),
        ...(made === 'pickups' ? [{ make: 'hole', d: box(152, top - 5, 13, gap * (count - 1) + 10, 5) }, { make: 'hole', d: box(190, top - 5, 13, gap * (count - 1) + 10, 5) }] : []),
        ...(made === 'fholes' ? [{ make: 'cut', d: fHole(158, 11, 1) }, { make: 'cut', d: fHole(158, HEIGHT - 11, -1) }] : []),
        { make: 'board', d: board },
        { make: 'groove', d: frets ? steps(FRETS).map((_, i) => `M${at(i + 1).toFixed(2)} ${top - 8}V${top + gap * (count - 1) + 8}`).join('') : '' },
        // The dots a player finds the places by.
        { make: 'mark', d: frets ? [3, 5, 7, 9].map((fret) => disc((at(fret) + at(fret - 1)) / 2, middle, 2.5)).join('') : '' },
        { make: 'bridge', d: `M${NUT} ${top - 8}V${top + gap * (count - 1) + 8}M${BRIDGE} ${top - 6}V${top + gap * (count - 1) + 6}` },
    ];
    const chordAt = (x: number) => {
        const fret = fretAt(x) + 0.5;
        return CHORDS.reduce((best, one) => (Math.abs(one.fret - fret) < Math.abs(best.fret - fret) ? one : best));
    };
    const stringAt = (y: number) => clamp(Math.round((y - top) / gap), 0, count - 1);
    /** The place on a string for a hand at `x`: the nearest one that is in C, so that nothing it plays is out of tune with the rest. */
    const stopAt = (string: number, x: number) => {
        const wanted = open[string]! + clamp(fretAt(x) + (frets ? 0.5 : 0), 0, most);
        const from = whiteUp(0, whitesFrom(0, open[string]!));
        const under = whiteUp(from, whitesFrom(from, Math.floor(wanted)));
        const over = whiteUp(from, whitesFrom(from, Math.floor(wanted)) + 1);
        const key = over - wanted < wanted - under ? over : under;
        return Math.max(0, key - open[string]!);
    };
    return {
        tones: count,
        rings: !bow,
        swings: 9,
        dies: bow ? Infinity : 0.5,
        strums: chords,
        under: (x, y, grip) => {
            if (y < top - gap / 2 - 4 || y > top + gap * (count - 1) + gap / 2 + 4) return null;
            const tone = stringAt(y);
            const stop = grip[tone] ?? 0;
            // Nearer to the bridge it is struck harder.
            return { tone, stop, key: open[tone]! + stop, velocity: 0.6 + 0.3 * clamp(x / BRIDGE, 0, 1) };
        },
        grip: (x, y): Grip | null => {
            if (x > END) return null;
            if (chords) {
                const { fret, shape } = chordAt(x);
                return shape.map((one) => fret + one);
            }
            const string = stringAt(y);
            return open.map((_, tone) => (tone === string ? stopAt(string, x) : null));
        },
        names: (grip) => (chords ? CHORDS.find(({ fret, shape }) => shape.every((one, i) => grip[i] === fret + one))?.name ?? '' : ''),
        place: (key, free) => {
            const sounds = folded(key, low, high);
            let best = { tone: 0, stop: Math.max(0, sounds - open[0]!) };
            let least = Infinity;
            open.forEach((one, tone) => {
                const stop = sounds - one;
                if (stop < 0 || stop > most) return;
                // As low on the neck as it goes, on a string that is free.
                const cost = stop + (free(tone) ? 0 : 100);
                if (cost < least) [best, least] = [{ tone, stop }, cost];
            });
            return best;
        },
        reach: (key, tone) => {
            const stop = folded(key, low, high) - open[tone]!;
            return stop >= 0 && stop <= 12 ? stop : null;
        },
        shapes: (tones, stroke) => {
            const swing = Math.min(7, gap * 0.36);
            const bowed = 186 + stroke * 2;
            const lean = 4;
            const [from, to] = [middle - 74 + stroke * 34, middle + 40 + stroke * 34];
            return [
                ...wood,
                ...tones.map(({ wide, lit, stop, finger }, i): Shape => ({ make: 'sweep', d: swept(at(stop * finger), yOf(i), BRIDGE, yOf(i), wide * swing), lit })),
                ...tones.map(({ swing: out, lit, stop, finger }, i): Shape => {
                    const held = at(stop * finger);
                    return { make: i < count / 2 ? 'cord' : 'thread', d: `M${NUT} ${yOf(i)}H${held.toFixed(2)}${bent(held, yOf(i), BRIDGE, yOf(i), out * swing).replace('M', 'L')}`, lit };
                }),
                ...tones.map(({ lit, stop, finger }, i): Shape => ({
                    make: 'finger', lit,
                    // Behind the fret, where a finger goes; an open string has none.
                    d: finger > 0.03 && stop > 0.3 ? disc(frets ? (at(stop) + at(Math.max(0, stop - 1))) / 2 : at(stop), yOf(i), Math.min(6, gap * 0.36) * finger) : '',
                })),
                ...(bow ? [
                    { make: 'hair', d: `M${bowed - lean} ${from.toFixed(2)}L${bowed + lean} ${to.toFixed(2)}` },
                    { make: 'stick', d: `M${bowed - lean + 6} ${(from - 3).toFixed(2)}Q${bowed + 3} ${((from + to) / 2).toFixed(2)} ${bowed + lean + 7} ${to.toFixed(2)}` },
                    { make: 'frog', d: box(bowed + lean - 1, to - 9, 9, 12, 2) },
                ] : []),
            ];
        },
        tune,
    };
}
