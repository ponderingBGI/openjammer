/** What a hand does at the pitch and the mod strip stays with the notes it was done to. */

import { beforeEach, describe, expect, it } from 'vitest';
import { phraseEdit, useInk, type Heard, type InkPlace } from '../ink';
import { drawnAbove, pushed, roundsWritten, stripAt, turnedOver, written, type StripLines } from '../strips';
import { timebase } from '../time';
import type { Arrangement, MidiSource } from '../types';
import { applyVerbs } from '../verbs';

const { press, release, push, begins, clear } = useInk.getState();
/** One tick a millisecond. */
const held: InkPlace = { tick: 0, rolling: false, ticksPerMs: 1 };
const on: Heard[] = [{ instrument: 'synth', pitch: 60, strips: ['bend', 'wheel'] }];
const phrase = () => useInk.getState().phrases.at(-1)!;
let id = 0;
const mint = (prefix: string) => `${prefix}${++id}`;
const song = (clips: Arrangement['tracks'][number]['clips'] = [], sources: Arrangement['sources'] = {}): Arrangement =>
    ({ id: 'a', name: 'a', ppq: 960, tempoBpm: 120, sources, graph: { nodes: [], conns: [] }, tracks: [{ id: 't', ref: 'synth', name: 'Synth', clips }] }) as Arrangement;
function keep(arrangement: Arrangement) {
    const { verbs } = phraseEdit(arrangement, 't', phrase(), timebase(arrangement), 10_000, mint);
    const { next, inverse } = applyVerbs(arrangement, verbs);
    return { next, back: applyVerbs(next, inverse).next, source: next.sources![next.tracks[0]!.clips[0]!.sourceId] as MidiSource };
}
const at = (line: StripLines['bend'], tick: number) => {
    const next = line!.findIndex((point) => point.tick >= tick);
    if (next <= 0) return line!.at(next)!.value;
    const [a, b] = [line![next - 1]!, line![next]!];
    return a.value + (b.value - a.value) * ((tick - a.tick) / (b.tick - a.tick));
};

beforeEach(clear);

describe('a strip pushed while notes are played', () => {
    it('is kept with the notes, and rests until it is pushed', () => {
        press('keys', 60, 100, 0, held, on);
        push('keys', 'bend', 0.5, 500, ['synth']);
        push('keys', 'bend', 0, 520, ['synth']);
        release('keys', 60, 900);
        const { source, back } = keep(song());
        expect(source.bend).toEqual([{ tick: 0, value: 0 }, { tick: 499, value: 0 }, { tick: 500, value: 0.5 }, { tick: 520, value: 0 }, { tick: 900, value: 0 }]);
        expect(source.wheel).toBeUndefined();
        expect(back.sources ?? {}).toEqual({});
    });

    it('is drawn with few points', () => {
        press('keys', 60, 100, 0, held, on);
        for (let i = 1; i <= 300; i++) push('keys', 'bend', i / 300, i * 2, ['synth']);
        release('keys', 60, 600);
        expect(phrase().strips!.bend!.length).toBeGreaterThan(290);
        expect(keep(song()).source.bend).toEqual([{ tick: 0, value: 0 }, { tick: 600, value: 1 }]);
    });

    it('is up from the first note when it was up before', () => {
        push('keys', 'wheel', 0.7, 0, ['synth']);
        press('keys', 60, 100, 1000, held, on);
        release('keys', 60, 1500);
        const { wheel } = keep(song()).source;
        expect(wheel![0]).toEqual({ tick: 0, value: 0.7 });
    });

    it('is nothing to an instrument that does not hear it', () => {
        push('keys', 'wheel', 0.7, 0, []);
        press('keys', 60, 100, 1000, held, [{ instrument: 'piano', pitch: 60 }]);
        push('keys', 'wheel', 0.2, 1100, []);
        expect(phrase().strips).toBeUndefined();
    });

    it('moves with the phrase when the song says where it began', () => {
        press('keys', 60, 100, 1000, held, on);
        push('keys', 'bend', 1, 1040, ['synth']);
        begins(phrase().id, 0, 1020);
        expect(phrase().strips!.bend!.at(-1)).toEqual({ tick: 20, value: 1 });
        begins(phrase().id, 0, 990);
        expect(phrase().strips!.bend!.at(-1)).toEqual({ tick: 50, value: 1 });
    });

    it('is written into the clip it is played over, and leaves the rest of it as it was', () => {
        const source: MidiSource = { id: 's', kind: 'midi', name: 's', notes: [], lengthTick: 3840, bend: [{ tick: 0, value: -0.5 }] };
        const clip = { id: 'c', sourceId: 's', startTick: 0, lengthTick: 7680, round: 3840 };
        press('keys', 60, 100, 0, { ...held, rolling: true, tick: 4840 }, on);
        push('keys', 'bend', 0.5, 100, ['synth']);
        release('keys', 60, 400);
        const before = song([clip], { s: source });
        const { next, back } = keep(before);
        const { bend } = next.sources!.s as MidiSource;
        expect(at(bend, 900)).toBeCloseTo(-0.5);
        expect(at(bend, 1050)).toBeLessThan(0.51);
        expect(at(bend, 1300)).toBeCloseTo(0.5);
        expect(at(bend, 1402)).toBeCloseTo(-0.5);
        expect(back).toEqual(before);
    });
});

describe('the lines of a source', () => {
    it('are at rest after what was played into notes that had none', () => {
        const wheel = pushed(undefined, 10, 1);
        expect(written({}, { wheel }, [{ from: 0, to: 100, at: 200 }]).wheel!.at(-1)).toEqual({ tick: 301, value: 0 });
        expect(written(null, { wheel }, [{ from: 0, to: 100, at: 0 }]).wheel!.at(-1)).toEqual({ tick: 100, value: 1 });
    });

    it('are turned over between two ticks, and twice is as they were', () => {
        const bend = [{ tick: 0, value: 0 }, { tick: 100, value: 0 }, { tick: 200, value: 1 }, { tick: 300, value: 1 }, { tick: 301, value: 0 }, { tick: 900, value: -1 }];
        const once = turnedOver({ bend }, 0, 400);
        expect([98, 150, 200, 250, 350].map((tick) => Math.round(stripAt(once.bend, tick) * 100) / 100 + 0)).toEqual([0, 1, 1, 0.5, 0]);
        expect(stripAt(once.bend, 900)).toBe(-1);
        const twice = turnedOver(once, 0, 400);
        for (let tick = 0; tick <= 900; tick += 50) expect(stripAt(twice.bend, tick)).toBeCloseTo(stripAt(bend, tick), 1);
    });

    it('draw a note two semitones up at the most, and let it quiver where the wheel is', () => {
        expect(drawnAbove({ bend: [{ tick: 0, value: 1 }] }, 5, 3)).toBe(2);
        expect(drawnAbove({}, 5, 3)).toBe(0);
        const wheel = Array.from({ length: 40 }, (_, x) => drawnAbove({ wheel: [{ tick: 0, value: 1 }] }, 0, x));
        expect(Math.max(...wheel)).toBeGreaterThan(0.4);
        expect(Math.min(...wheel)).toBeLessThan(-0.4);
    });

    it('go round a loop with the phrase', () => {
        expect(roundsWritten(700, 2100, 1000)).toEqual([{ from: 0, to: 300, at: 700 }, { from: 300, to: 1300, at: 0 }, { from: 1300, to: 1400, at: 0 }]);
        expect(roundsWritten(-50, 100, 1000)).toEqual([{ from: 0, to: 50, at: 950 }, { from: 50, to: 150, at: 0 }]);
    });
});
