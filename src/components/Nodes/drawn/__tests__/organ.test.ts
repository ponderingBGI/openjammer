import { describe, expect, it } from 'vitest';
import { DRAWBARS } from '../../../../core/liveFaces';
import type { Kind } from '../../../../core/protocol';
import shipped from '../../../../core/__tests__/fixtures/kinds.json';
import { ALL_OUT, BARS, BARS_WIDTH, barAt, DRUM, HEIGHT, HORN, outAt, passed, SPEAKER, turn, WIDTH, xOf, yOf, type Turning } from '../organ';

const KINDS = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));

describe('the drawbars of an organ', () => {
    it('are the inputs that both organs have, and start as far out in the one as in the other', () => {
        expect(BARS.map(({ port }) => port)).toEqual([...DRAWBARS]);
        const inputs = (kind: string) => BARS.map(({ port }) => KINDS.get(kind)!.in.find(({ name }) => name === port)).map((port) => [port?.name, port?.default, port?.min, port?.max]);
        expect(inputs('instrument.organ')).toEqual(inputs('audio.organ'));
        expect(inputs('audio.organ').every(([, , min, max]) => min === 0 && max === ALL_OUT)).toBe(true);
    });

    it('are as far out as the hand is down, and stay on the card', () => {
        for (let out = 0; out <= ALL_OUT; out++) expect(outAt(yOf(out))).toBeCloseTo(out);
        expect([outAt(-50), outAt(500)]).toEqual([0, ALL_OUT]);
        expect(yOf(ALL_OUT)).toBeLessThan(HEIGHT);
        expect(BARS.map((_, bar) => barAt(xOf(bar)))).toEqual(BARS.map((_, bar) => bar));
        expect(SPEAKER.x - SPEAKER.r).toBeGreaterThan(BARS_WIDTH);
        expect(SPEAKER.x + SPEAKER.r).toBeLessThan(WIDTH);
        expect(passed([xOf(0), 20], [xOf(4), 60]).map(([bar, y]) => [bar, Math.round(y)])).toEqual([[1, 30], [2, 40], [3, 50], [4, 60]]);
    });
});

describe('the speaker', () => {
    const after = (from: Turning, how: typeof HORN | typeof DRUM, rotor: number | null, seconds: number) => {
        let it = from;
        for (let i = 0; i < seconds * 60; i++) it = turn(it, how, rotor, 1 / 60);
        return it;
    };
    const still: Turning = { speed: 0, place: 0 };

    it('takes its time to speed up, the drum longer than the horn', () => {
        const slow = { ...still, speed: HORN.turns[0] };
        expect(after(slow, HORN, 1, 1).speed).toBeGreaterThan(6);
        expect(after({ ...still, speed: DRUM.turns[0] }, DRUM, 1, 1).speed).toBeLessThan(4);
        expect(after(slow, HORN, 1, 10).speed).toBeCloseTo(HORN.turns[1]);
        expect(after(slow, HORN, 0.5, 10).speed).toBeCloseTo((HORN.turns[0] + HORN.turns[1]) / 2);
    });

    it('comes to rest with nothing to turn for, and is always somewhere in one turn', () => {
        const fast = after(still, DRUM, 1, 10);
        expect(fast.place).toBeGreaterThanOrEqual(0);
        expect(fast.place).toBeLessThan(1);
        expect(after(fast, DRUM, null, 12).speed).toBeLessThan(0.02);
    });
});
