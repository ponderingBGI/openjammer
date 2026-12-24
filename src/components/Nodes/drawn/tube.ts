/**
 * What is blown: the air in it is as long as up to the first open hole, and that
 * air is what sounds. A hand holds it where the note is, the lowest far out, and
 * it sounds for as long as it is held. A brass instrument has its valves instead
 * of holes, a harmonica a reed in each of its chambers.
 */

import { folded, whitesFrom, whiteUp, type Body } from './body';
import { HEIGHT, WIDTH, clamp, steps, through, type Point } from './drawing';
import { box, disc, type Shape } from './shapes';

interface Tube {
    /** The lowest white key, and how many there are. */
    low: number;
    count: number;
    /** Half its width at the mouth and at the end, and how far the bell goes out from there. */
    bore: readonly [mouth: number, end: number];
    bell: number;
    valves?: boolean;
    tune: readonly number[];
}

const MIDDLE = HEIGHT / 2;
/** The places along the air that are drawn. */
const PLACES = steps(65);
/** Which of the three valves go down for so many semitones below the open tube. */
const VALVES = [[], [1], [0], [0, 1], [1, 2], [0, 2], [0, 1, 2]] as const;

export function tubeOf({ low, count, bore: [mouth, end], bell, valves = false, tune }: Tube): Body {
    const [from, to] = [16, WIDTH - (bell > 8 ? 14 : 22)];
    const flare = 46;
    const last = whiteUp(low, count - 1);
    const middle = valves ? MIDDLE + 14 : MIDDLE;
    /** Half its width along the way. */
    const half = (x: number) => mouth + (end - mouth) * ((x - from) / (to - from)) + bell * clamp((x - (to - flare)) / flare, 0, 1) ** 3;
    const edge = steps(41).map((t) => from + t * (to - from));
    const wall = `${through([...edge.map((x): Point => [x, middle - half(x)]), ...[...edge].reverse().map((x): Point => [x, middle + half(x)])])}Z`;
    /** The place where the air ends for a key: the highest near the mouth. */
    const holes = to - (bell > 0 ? flare * 0.7 : 14);
    const placeOf = (steps: number) => holes - ((holes - from - 46) * steps) / (count - 1);
    const reach = (stop: number) => (valves ? to : placeOf(stop));
    const across = PLACES.map((t) => Math.sin(Math.PI * t));
    return {
        tones: 1, rings: false, swings: 4, dies: Infinity, tune,
        under: (x) => {
            const stop = clamp(Math.round(((holes - x) / (holes - from - 46)) * (count - 1)), 0, count - 1);
            return { tone: 0, stop, key: whiteUp(low, stop), velocity: 0.75 };
        },
        place: (key) => ({ tone: 0, stop: whitesFrom(low, folded(key, low, last)) }),
        shapes: ([now]) => {
            const { wide, swing, lit, stop } = now!;
            const long = reach(stop);
            // More waves fit in for a higher note.
            const waves = 1 + stop * 0.5;
            const air = PLACES.map((t, i): Point => {
                const x = from + 4 + t * (long - from - 4);
                return [x, middle + (valves ? 0 : half(x) * 0.35) + Math.sin(2 * Math.PI * waves * t) * across[i]! * half(x) * (valves ? 0.8 : 0.5) * (wide ? swing : 0)];
            });
            const semitones = (last - whiteUp(low, Math.round(stop))) % 7;
            return [
                { make: 'frame', d: wall },
                { make: 'air', d: `${through([...PLACES.map((t): Point => [from + t * (long - from), middle - half(from + t * (long - from)) + 1.5]), ...[...PLACES].reverse().map((t): Point => [from + t * (long - from), middle + half(from + t * (long - from)) - 1.5])])}Z`, lit },
                { make: 'breath', d: through(air), lit },
                ...(valves ? [0, 1, 2].flatMap((i): Shape[] => {
                    const down = lit > 0.05 && (VALVES[semitones]! as readonly number[]).includes(i) ? 9 : 0;
                    const x = 88 + i * 22;
                    return [{ make: 'bar', d: box(x, middle - 27, 15, 44, 5) }, { make: 'bar', d: box(x + 5, middle - 42 + down, 5, 16, 1) }, { make: 'bar', d: box(x - 1, middle - 46 + down, 17, 6, 3), lit: down / 9 * lit }];
                }) : Array.from({ length: count - 1 }, (_, i): Shape => {
                    // All but the last few are under the fingers: those beyond the end of the air are open.
                    const covered = i + 1 > Math.round(stop) && lit > 0.05;
                    return { make: 'key', d: disc(placeOf(i + 0.5), middle - half(placeOf(i + 0.5)) * 0.42, Math.min(3.4, half(placeOf(i + 0.5)) * 0.42)), lit: covered ? lit : 0 };
                })),
            ];
        },
    };
}
/** The ten chambers of a harmonica in C: what each sounds when it is blown, above, and drawn, below. */
const BLOWN = [60, 64, 67, 72, 76, 79, 84, 88, 91, 96];
const DRAWN = [62, 67, 71, 74, 77, 81, 83, 86, 89, 93];
export function harmonica(tune: readonly number[]): Body {
    const all = [...BLOWN, ...DRAWN];
    const [left, wide, top] = [18, (WIDTH - 36) / 10, 30];
    const chamber = (tone: number) => ({ x: left + (tone % 10) * wide, y: top + (tone < 10 ? 0 : 23) });
    return {
        tones: 20, rings: false, swings: 5, dies: Infinity, tune,
        under: (x, y) => {
            if (y < top - 8 || y > top + 52) return null;
            const tone = clamp(Math.floor((x - left) / wide), 0, 9) + (y > top + 22 ? 10 : 0);
            return { tone, stop: 0, key: all[tone]!, velocity: 0.75 };
        },
        place: (key, free) => {
            const sounds = folded(key, 60, 96);
            // The nearest reed, and of two alike one that is free.
            const cost = (tone: number) => Math.abs(all[tone]! - sounds) + (free(tone) ? 0 : 0.5);
            return { tone: all.reduce((best, _, tone) => (cost(tone) < cost(best) ? tone : best), 0), stop: 0 };
        },
        shapes: (tones) => [
            { make: 'frame', d: box(6, 14, WIDTH - 12, HEIGHT - 28, 12) },
            { make: 'groove', d: `M18 21H${WIDTH - 18}M18 ${HEIGHT - 21}H${WIDTH - 18}` },
            ...tones.map(({ lit, swing }, tone): Shape => {
                const { x, y } = chamber(tone);
                return { make: 'reed', d: box(x + 2, y + (tone < 10 ? 0 : 1) + swing * 0.8, wide - 4, 20, 3), lit };
            }),
        ],
    };
}
