/** Every recorded instrument as the thing it is: what a hand plays on it, and how it shows what is played. */

import { describe, expect, it } from 'vitest';
import { DRUM_KITS, RECORDED, recordedOf } from '../../../../core/recorded';
import { BODIES } from '../bodies';
import { BodyMotion, tuneOf, type Body, type Grip } from '../body';
import { HEIGHT, WIDTH } from '../drawing';

const GUITAR = BODIES['instrument.acoustic-guitar']!;
const VIOLIN = BODIES['instrument.violin']!;
const PIANO = BODIES['instrument.piano']!;
const free = () => true;
/** What a hand that goes from one place to another in a straight line sounds. */
function along(body: Body, [x, y]: readonly [number, number], [toX, toY]: readonly [number, number], grip: Grip = []) {
    const played: { tone: number; key: number }[] = [];
    for (let i = 0; i <= 200; i++) {
        const on = body.under(x + ((toX - x) * i) / 200, y + ((toY - y) * i) / 200, grip);
        if (on && (on.tone !== played.at(-1)?.tone || on.key !== played.at(-1)?.key)) played.push({ tone: on.tone, key: on.key });
    }
    return played;
}
/** What is seen of a body: the air in a tube that nobody blows is not. */
const seenOf = (body: Body, { tones, stroke }: Pick<BodyMotion, 'tones' | 'stroke'>) => JSON.stringify(body.shapes(tones, stroke).filter(({ make, lit }) => lit !== 0 || (make !== 'air' && make !== 'breath')));
const until = (motion: BodyMotion, seconds: number) => {
    let moving = false;
    for (let t = 0; t < seconds; t += 1 / 60) moving = motion.step(1 / 60);
    return moving;
};

it('there is one for every recorded instrument but the drums, the organ and the synths', () => {
    const without = RECORDED.filter(({ kind }) => !BODIES[kind] && !DRUM_KITS.has(kind)).map(({ kind }) => kind);
    expect(without.filter((kind) => !kind.startsWith('instrument.synth'))).toEqual(['instrument.organ']);
    expect(Object.keys(BODIES).filter((kind) => !recordedOf(kind))).toEqual([]);
});

describe.each(Object.entries(BODIES))('%s', (kind, body) => {
    it('has a sound for a hand wherever it can be played, and each is one the instrument has', () => {
        const { keys: [low, high], sets } = recordedOf(kind)!;
        const found = new Set<number>();
        for (let x = 1; x < WIDTH; x += 3) for (let y = 1; y < HEIGHT; y += 3) {
            const on = body.under(x, y, body.grip?.(x, y) ?? []);
            if (!on) continue;
            expect(on.tone).toBeGreaterThanOrEqual(0);
            expect(on.tone).toBeLessThan(body.tones);
            expect(on.velocity).toBeGreaterThan(0.2);
            expect(on.velocity).toBeLessThanOrEqual(1);
            found.add(on.key + (sets['transpose'] ?? 0));
        }
        expect(found.size).toBeGreaterThan(9);
        expect(Math.min(...found)).toBeGreaterThanOrEqual(low);
        expect(Math.max(...found)).toBeLessThanOrEqual(high);
    });

    it('shows any key somewhere, one that is too low or too high by octaves', () => {
        for (let key = 0; key < 128; key++) {
            const { tone, stop } = body.place(key, free);
            expect(Number.isInteger(tone) && tone >= 0 && tone < body.tones, `${key} on ${tone}`).toBe(true);
            expect(Number.isFinite(stop) && stop >= 0, `${key} at ${stop}`).toBe(true);
        }
    });

    it('is as many shapes however it is played, and rests when it is not', () => {
        const motion = new BodyMotion(body);
        const makes = body.shapes(motion.tones, 0).map(({ make }) => make);
        const rest = seenOf(body, motion);
        const seen = new Set<string>();
        for (const key of body.tune) {
            motion.on(key, 0.8);
            for (let i = 0; i < 4; i++) {
                motion.step(1 / 60);
                const now = body.shapes(motion.tones, motion.stroke);
                expect(now.map(({ make }) => make)).toEqual(makes);
                for (const { d, lit = 0 } of now) {
                    expect(d).not.toMatch(/NaN|Infinity|undefined/);
                    expect(lit).toBeGreaterThanOrEqual(0);
                    expect(lit).toBeLessThanOrEqual(1);
                }
                seen.add(JSON.stringify(now));
            }
        }
        expect(seen.size).toBeGreaterThan(4);
        motion.only([]);
        expect(until(motion, 12)).toBe(false);
        expect(seenOf(body, { tones: motion.tones, stroke: 0 })).toBe(rest);
    });

    it('plays its tune by itself on the shelf', () => {
        const at = (time: number, alive: number) => seenOf(body, tuneOf(body, time, alive));
        expect(new Set([0.05, 0.3, 0.52, 0.9, 1.4].map((time) => at(time, 1))).size).toBeGreaterThan(3);
        expect(at(0.3, 0)).toBe(at(0.9, 0));
    });
});

describe('a guitar', () => {
    it('is strummed: the hand goes over six strings and all of a chord sounds, from the lowest', () => {
        const grip = GUITAR.grip!(60, 10)!;
        const played = along(GUITAR, [60, 0], [60, HEIGHT], grip);
        expect(played.map(({ tone }) => tone)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(played.map(({ key }) => key)).toEqual([...played.map(({ key }) => key)].sort((a, b) => a - b));
        expect(GUITAR.names!(grip)).toMatch(/^[A-G]m?$/);
    });

    it('has the chords that go together in C over its neck', () => {
        const chords = new Map<string, Grip>();
        for (let x = 1; x < WIDTH; x++) {
            const grip = GUITAR.grip!(x, 50);
            if (grip) chords.set(GUITAR.names!(grip), grip);
        }
        expect([...chords.keys()].sort()).toEqual(['Am', 'C', 'Dm', 'Em', 'F', 'G']);
        for (const grip of chords.values()) for (const { key } of along(GUITAR, [60, 0], [60, HEIGHT], grip)) expect([0, 2, 4, 5, 7, 9, 11]).toContain(key % 12);
    });

    it('lays the notes of a chord from a cable on strings of their own', () => {
        const motion = new BodyMotion(GUITAR);
        for (const key of [40, 47, 52, 55, 59, 64]) motion.on(key, 0.8);
        expect(motion.tones.filter(({ lit }) => lit > 0)).toHaveLength(6);
    });

    it('shows every chord that was strummed on it as it was strummed, when the song plays it', () => {
        for (let x = 5; x < 120; x += 5) {
            const grip = GUITAR.grip!(x, 50);
            if (!grip) continue;
            const motion = new BodyMotion(GUITAR);
            for (const { key } of along(GUITAR, [60, 0], [60, HEIGHT], grip)) { motion.on(key, 0.8); motion.step(1 / 60); }
            until(motion, 0.4);
            expect(motion.tones.map(({ stop }) => Math.round(stop)), GUITAR.names!(grip)).toEqual([...grip] as number[]);
        }
    });
});

describe('a bowed string', () => {
    it('sounds for as long as it is held, and the bow goes to and fro', () => {
        const motion = new BodyMotion(VIOLIN);
        motion.on(76, 0.8);
        const strokes: number[] = [];
        for (let i = 0; i < 240; i++) { expect(motion.step(1 / 60)).toBe(true); strokes.push(motion.stroke); }
        expect(Math.max(...strokes) - Math.min(...strokes)).toBeGreaterThan(1.5);
        motion.off(76);
        expect(until(motion, 3)).toBe(false);
    });
});

describe('a piano', () => {
    it('has black keys above and white ones all the way down', () => {
        const [above, below] = [along(PIANO, [0, 65], [WIDTH, 65]), along(PIANO, [0, 98], [WIDTH, 98])];
        expect(above.some(({ key }) => [1, 3, 6, 8, 10].includes(key % 12))).toBe(true);
        expect(below.every(({ key }) => [0, 2, 4, 5, 7, 9, 11].includes(key % 12))).toBe(true);
        expect(below.map(({ key }) => key)).toEqual([...new Set(below.map(({ key }) => key))].sort((a, b) => a - b));
    });

    it('has a key down for as long as it is held, and up again after it', () => {
        const motion = new BodyMotion(PIANO);
        const { tone } = PIANO.place(60, free);
        motion.on(60, 0.8);
        until(motion, 2);
        expect(motion.tones[tone]!.down).toBeGreaterThan(0.95);
        motion.off(60);
        until(motion, 0.5);
        expect(motion.tones[tone]!.down).toBeLessThan(0.05);
    });
});
