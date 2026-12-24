/** What the ear at a microphone takes for a phrase, and that it keeps all of it. */

import { describe, expect, it } from 'vitest';
import { Ear, type Take } from '../soundInk';

const RATE = 48000;
/** A quiet room: the same faint noise every time. */
function room(seconds: number, level = 0.0006): Float32Array {
    let seed = 7;
    return Float32Array.from({ length: Math.round(seconds * RATE) }, () => {
        seed = (seed * 16807) % 2147483647;
        return (seed / 2147483647 - 0.5) * 2 * level;
    });
}
/** The room with a tone from `at` seconds on. */
function sing(into: Float32Array, at: number, seconds: number, level = 0.2): Float32Array {
    const from = Math.round(at * RATE);
    for (let i = 0; i < seconds * RATE; i++) into[from + i]! += level * Math.sin((2 * Math.PI * 220 * i) / RATE);
    return into;
}
function listen(sound: Float32Array, step = 2400): { ear: Ear; begun: Take[]; over: Take[] } {
    const [begun, over]: Take[][] = [[], []];
    const ear = new Ear(RATE, 1, (take) => (take.over ? over! : begun!).push(take));
    for (let at = 0; at < sound.length; at += step) ear.hear(at, sound.subarray(at, at + step));
    return { ear, begun: begun!, over: over! };
}

describe('the ear at a microphone', () => {
    it('hears nothing in a quiet room, nor in a knock on the table', () => {
        const sound = room(6);
        sing(sound, 2, 0.03, 0.6);
        expect(listen(sound).begun).toHaveLength(0);
    });

    it('keeps a phrase from its very first sound, and ends it a moment after the last', () => {
        const sound = sing(room(8), 2, 1.5);
        const { begun: [take], over } = listen(sound);
        expect(over).toEqual([take!]);
        expect((take!.at + take!.lead) / RATE).toBeCloseTo(2, 2);
        expect(take!.seconds).toBeCloseTo(1.9, 1);
        // Sample for sample, with a second of the room before it.
        const [heard] = take!.sound();
        expect(take!.lead).toBeCloseTo(RATE, -1);
        expect(heard!.every((x, i) => x === sound[take!.at + i])).toBe(true);
    });

    it('takes a breath for part of the phrase, and what comes after a while for another', () => {
        const sound = room(14);
        for (const at of [1, 3, 9]) sing(sound, at, 1);
        expect(listen(sound).over.map((take) => Math.round((take.at + take.lead) / RATE))).toEqual([1, 9]);
    });

    it('goes on without a gap where a phrase is cut', () => {
        const sound = sing(room(6), 1, 4);
        const over: Take[] = [];
        const ear = new Ear(RATE, 1, (take) => { if (take.over) over.push(take); });
        for (let at = 0; at < sound.length; at += 2400) {
            ear.hear(at, sound.subarray(at, at + 2400));
            if (at === 48 * 2400) ear.cut(116_000);
        }
        expect(over).toHaveLength(1);
        expect(over[0]!.at + over[0]!.frames).toBe(116_000);
        expect(ear.take!.at + ear.take!.lead).toBe(116_000);
        ear.take!.stop();
        expect(over).toHaveLength(2);
        expect(over[1]!.sound()[0]![over[1]!.lead + 100]).toBe(sound[116_100]);
    });

    it('is not deaf in a loud room, and gets used to one that gets louder', () => {
        const loud = room(16, 0.02);
        expect(listen(loud).begun).toHaveLength(0);
        sing(loud, 12, 1, 0.3);
        expect(listen(loud).begun).toHaveLength(1);
    });

    it('ends what it hears when some of it is lost', () => {
        const sound = sing(room(6), 1, 4);
        const over: Take[] = [];
        const ear = new Ear(RATE, 1, (take) => { if (take.over) over.push(take); });
        ear.hear(0, sound.subarray(0, 100_000));
        ear.hear(150_000, sound.subarray(150_000, 200_000));
        expect(over.map((take) => take.at + take.frames)).toEqual([100_000]);
        expect(ear.take!.at + ear.take!.lead).toBe(150_000);
    });

    it('draws what it holds, from the first sound on', () => {
        const { over: [take] } = listen(sing(room(8), 2, 1.5));
        const picture = take!.picture(20, (take!.seconds * RATE) / 20);
        expect(picture[2]).toBeCloseTo(-0.2, 1);
        expect(picture[3]).toBeCloseTo(0.2, 1);
        expect(Math.abs(picture[39]!)).toBeLessThan(0.01);
    });

    it('keeps all of what is recorded, quiet and knocks too, to where it is told to rest', () => {
        const ear = (sound: Float32Array) => {
            const takes: Take[] = [];
            const ear = new Ear(RATE, 1, (take) => { if (!take.over) takes.push(take); });
            for (let at = 0; at < sound.length; at += 2400) {
                ear.hear(at, sound.subarray(at, at + 2400));
                if (ear.next === RATE + 2400) ear.record(RATE + 1000);
                if (ear.next === 7 * RATE) ear.rest(7 * RATE);
            }
            return takes;
        };
        const [take, ...more] = ear(sing(room(12), 3, 0.03));
        expect(more).toEqual([]);
        expect(take!.at + take!.lead).toBe(RATE + 1000);
        expect(take!.over).toBe(true);
        expect(take!.at + take!.frames).toBe(7 * RATE);
        // What sounds on after it is another phrase.
        const [cut, next] = ear(sing(room(12), 6, 2));
        expect(cut!.at + cut!.frames).toBe(7 * RATE);
        expect(next!.at + next!.lead).toBeGreaterThanOrEqual(7 * RATE);
    });
});
