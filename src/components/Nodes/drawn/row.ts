/**
 * What lies side by side, one for each key: the strings of a harp, the bars of a
 * marimba, the tines of a thumb piano, tubes that hang, the keys of a piano with
 * what they strike behind them. A hand that slides over them plays each it comes to.
 */

import { folded, isWhite, whitesFrom, whiteUp, type Body, type Tone } from './body';
import { HEIGHT, WIDTH, clamp } from './drawing';
import { bent, box, swept, type Shape } from './shapes';

/** The white keys from one on, so many of them. */
const whites = (from: number, count: number) => Array.from({ length: count }, (_, i) => whiteUp(from, i));
const none = '';

/** Strings from the neck of a harp down to its body: long ones for the low keys. */
export function harpOf(low: number, count: number, tune: readonly number[]): Body {
    const keys = whites(low, count);
    const gap = (WIDTH - 40) / (count - 1);
    const xOf = (i: number) => 24 + i * gap;
    /** The neck, high where the pillar is, down and up again; and the body the strings stand on. */
    const above = (t: number) => 9 + 15 * Math.sin(Math.PI * Math.min(1, t * 1.25)) ** 2 + 12 * t;
    const below = (t: number) => HEIGHT - 8 - 58 * t ** 1.35;
    const along = keys.map((_, i) => i / (count - 1));
    const course = (y: (t: number) => number) => along.map((t, i) => `${xOf(i).toFixed(1)} ${y(t).toFixed(1)}`).join('L');
    return {
        tones: count, rings: true, swings: 8, dies: 0.7, tune,
        under: (x) => {
            const tone = clamp(Math.round((x - xOf(0)) / gap), 0, count - 1);
            return { tone, stop: 0, key: keys[tone]!, velocity: 0.7 };
        },
        place: (key) => ({ tone: whitesFrom(low, folded(key, low, keys[count - 1]!)), stop: 0 }),
        shapes: (tones) => [
            { make: 'frame', d: `M${xOf(0) - 9} ${HEIGHT - 5}V${above(0) - 1}L${course((t) => above(t) - 2)}L${xOf(count - 1) + 7} ${(below(1) - 2).toFixed(1)}L${[...along].reverse().map((t, i) => `${xOf(count - 1 - i).toFixed(1)} ${(below(t) + 3).toFixed(1)}`).join('L')}Z` },
            ...tones.map(({ wide, lit }, i): Shape => ({ make: 'sweep', d: swept(xOf(i), above(along[i]!), xOf(i), below(along[i]!), wide * 3.6), lit })),
            // Every C is marked, as on a real one: a player finds the others by it.
            ...tones.map(({ swing, lit }, i): Shape => ({ make: keys[i]! % 12 === 0 ? 'cord' : 'thread', d: bent(xOf(i), above(along[i]!), xOf(i), below(along[i]!), swing * 3.6), lit })),
        ],
    };
}

interface Bars {
    /** The lowest white key, and how many there are. */
    low: number;
    count: number;
    /** How long the lowest and the highest are, as parts of the room, and how wide. */
    long: number;
    short: number;
    wide: number;
    /** They hang from a rail and swing, and do not lie. */
    hang?: boolean;
    tune: readonly number[];
}

/** Bars or tubes, the black keys in a row of their own behind the white ones. */
export function barsOf({ low, count, long, short, wide, hang = false, tune }: Bars): Body {
    const last = whiteUp(low, count - 1);
    const keys = Array.from({ length: last - low + 1 }, (_, i) => low + i);
    const gap = (WIDTH - 8) / count;
    const front = hang ? 0 : 41;
    /** Where the middle of a bar is, how long it is, and where it begins. */
    const laid = keys.map((key) => {
        const white = isWhite(key);
        const x = 4 + gap * (whitesFrom(low, key) + (white ? 0.5 : 1));
        const t = (key - low) / (last - low);
        const room = white ? HEIGHT - front - 8 : hang ? HEIGHT - 26 : front - 7;
        const length = room * (long + (short - long) * t);
        return { key, white, x, length, y: hang ? 11 : white ? front + 4 + (room - length) / 2 : 4 + (room - length) / 2 };
    });
    // The white ones lie in front, so they are drawn after the black ones where they hang.
    const order = [...laid.keys()].sort((a, b) => Number(laid[a]!.white) - Number(laid[b]!.white));
    const under = (x: number, y: number) => {
        for (const tone of [...order].reverse()) {
            const bar = laid[tone]!;
            if (Math.abs(x - bar.x) <= gap / 2 && y >= bar.y - 4 && y <= bar.y + bar.length + 4 && (bar.white || Math.abs(x - bar.x) <= wide / 2 + 1)) return { tone, bar };
        }
        return null;
    };
    const drawn = ({ x, y, length }: (typeof laid)[number], { swing, down }: Tone) => {
        if (!hang) return box(x - wide / 2, y + down * 1.6, wide, length, Math.min(4, wide / 2 - 0.5));
        // A tube goes to and fro on its string, the longer the further.
        const out = swing * length * 0.09;
        const half = wide / 2;
        return `M${(x - half).toFixed(2)} ${y}h${wide}l${out.toFixed(2)} ${length.toFixed(2)}h${-wide}Z`;
    };
    return {
        tones: laid.length, rings: true, swings: hang ? 1.3 : 9, dies: hang ? 0.9 : 0.4, tune,
        under: (x, y) => {
            const on = under(x, y);
            if (!on) return null;
            // Loudest in the middle, where a player strikes it.
            const out = Math.abs(y - on.bar.y - on.bar.length / 2) / (on.bar.length / 2);
            return { tone: on.tone, stop: 0, key: on.bar.key, velocity: 0.9 - 0.35 * clamp(out, 0, 1) };
        },
        place: (key) => ({ tone: folded(key, low, last) - low, stop: 0 }),
        shapes: (tones) => [
            { make: 'frame', d: hang ? box(2, 4, WIDTH - 4, 6, 3) : none },
            ...order.map((tone): Shape => ({ make: laid[tone]!.white ? 'bar' : 'under', d: drawn(laid[tone]!, tones[tone]!), lit: tones[tone]!.lit })),
        ],
    };
}

/** A thumb piano: the longest tine in the middle, and up from there to the left and to the right by turns. */
export function tinesOf(low: number, count: number, tune: readonly number[]): Body {
    const keys = whites(low, count);
    const middle = (count - 1) / 2;
    const placeOf = (i: number) => middle + (i % 2 ? -(i + 1) / 2 : i / 2);
    const gap = (WIDTH - 16) / count;
    const xOf = (i: number) => 8 + gap * (placeOf(i) + 0.5);
    const longOf = (i: number) => 80 - (46 * i) / (count - 1);
    return {
        tones: count, rings: true, swings: 11, dies: 0.5, tune,
        under: (x, y) => {
            if (y < 6) return null;
            const place = clamp(Math.floor((x - 8) / gap), 0, count - 1);
            const tone = place < middle ? 2 * (middle - place) - 1 : 2 * (place - middle);
            return { tone, stop: 0, key: keys[tone]!, velocity: 0.75 };
        },
        place: (key) => ({ tone: whitesFrom(low, folded(key, low, keys[count - 1]!)), stop: 0 }),
        shapes: (tones) => [
            ...tones.map(({ swing, down, lit }, i): Shape => ({ make: 'bar', d: box(xOf(i) - gap * 0.34, 4, gap * 0.68, longOf(i) + 14 - down * 3 + swing * 2.5, 3.5), lit })),
            { make: 'rail', d: box(6, 14, WIDTH - 12, 5, 2.5) },
        ],
    };
}

/** A few octaves of keys, and behind each what it makes sound. On a harpsichord the long keys are the dark ones. */
export function keysOf(behind: 'strings' | 'tines' | 'pipes', tune: readonly number[], [long, short] = ['ivory', 'ebony']): Body {
    const [low, count] = [48, 22];
    const last = whiteUp(low, count - 1);
    const keys = Array.from({ length: last - low + 1 }, (_, i) => low + i);
    const wide = WIDTH / count;
    const front = 58;
    const deep = HEIGHT - front;
    const black = deep * 0.6;
    const laid = keys.map((key) => {
        const white = isWhite(key);
        const at = whitesFrom(low, key);
        const t = (key - low) / (last - low);
        return { key, white, x: white ? at * wide : (at + 1) * wide, t };
    });
    const order = [...laid.keys()].sort((a, b) => Number(laid[b]!.white) - Number(laid[a]!.white));
    /** What sounds stands side by side, not where its key is: only pipes stand over their keys. */
    const middleOf = ({ key, white, x }: (typeof laid)[number]) => (behind !== 'pipes' ? ((key - low + 0.5) / keys.length) * WIDTH : white ? x + wide / 2 : x);
    /** How far up it goes: the wing of a grand piano, the short tines of an electric one, the pipes of an organ as they stand in a church. */
    const topOf = (one: (typeof laid)[number]) => {
        if (behind === 'tines') return front - 12 - 16 * (1 - one.t);
        if (behind === 'pipes') return 6 + 24 * Math.abs(Math.sin(Math.PI * 3 * (middleOf(one) / WIDTH)));
        return 5 + 40 * (1 - Math.cos(Math.PI * one.t ** 0.9)) * 0.5;
    };
    return {
        tones: laid.length, rings: false, swings: 9, dies: 1, tune,
        under: (x, y) => {
            if (y < front - 3) return null;
            const depth = clamp((y - front) / deep, 0, 1);
            const onBlack = y < front + black && laid.findIndex((one) => !one.white && Math.abs(x - one.x) <= wide * 0.32);
            const tone = typeof onBlack === 'number' && onBlack >= 0 ? onBlack : whiteUp(low, clamp(Math.floor(x / wide), 0, count - 1)) - low;
            return { tone, stop: 0, key: keys[tone]!, velocity: 0.45 + 0.5 * depth };
        },
        place: (key) => ({ tone: folded(key, low, last) - low, stop: 0 }),
        shapes: (tones) => {
            const strings = behind === 'strings';
            const sounding = laid.map((one, i): Shape => {
                const { swing, lit } = tones[i]!;
                const [x, top] = [middleOf(one), topOf(one)];
                if (strings) return { make: 'thread', d: bent(x, top, x, front - 4, swing * 2.4), lit };
                if (behind === 'tines') return { make: 'bar', d: box(x - 1.8 + swing, top, 3.6, front - 4 - top, 1.6), lit };
                return { make: one.white ? 'bar' : 'under', d: one.white ? `M${(x - 3.6).toFixed(2)} ${front - 4}V${top.toFixed(2)}h7.2V${front - 4}L${x.toFixed(2)} ${front}ZM${(x - 2).toFixed(2)} ${front - 12}h4` : none, lit };
            });
            return [
                { make: 'frame', d: strings ? `M1 ${front - 2}V${(topOf(laid[0]!) - 3).toFixed(1)}L${laid.map((one) => `${middleOf(one).toFixed(1)} ${(topOf(one) - 3).toFixed(1)}`).join('L')}L${WIDTH - 1} ${(topOf(laid.at(-1)!) - 3).toFixed(1)}V${front - 2}Z` : none },
                ...laid.map((one, i): Shape => ({ make: 'sweep', d: strings ? swept(middleOf(one), topOf(one), middleOf(one), front - 4, tones[i]!.wide * 2.4) : none, lit: tones[i]!.lit })),
                ...sounding,
                ...order.map((i): Shape => {
                    const { white, x } = laid[i]!;
                    const { down } = tones[i]!;
                    return white
                        ? { make: long!, d: box(x + 0.5, front, wide - 1, deep - 4 + 3 * down, 2.4), lit: clamp(down, 0, 1) }
                        : { make: short!, d: box(x - wide * 0.3, front, wide * 0.6, black - 3 + 2 * down, 1.6), lit: clamp(down, 0, 1) };
                }),
            ];
        },
    };
}
