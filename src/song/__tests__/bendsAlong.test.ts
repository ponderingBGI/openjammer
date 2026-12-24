/** Notes that are moved, copied or taken away inside a clip have their bends with them. */

import { describe, expect, it } from 'vitest';
import { copyNotes, eraseNotes, moveNotes } from '../ops';
import { stripAt } from '../strips';
import type { Arrangement, ArrangementClip, MidiSource } from '../types';
import { applyVerbs, type Verb } from '../verbs';

const BAR = 3840;
/** A beat long each, at beat 1, 3 and 4 of the first bar. The second is bent up, from a little before it to a little after. */
const song = (clip: Partial<ArrangementClip> = {}): Arrangement => ({
    name: 'Song', ppq: 960, tempoBpm: 120, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: { s: {
        id: 's', kind: 'midi', name: 'Line', lengthTick: 2 * BAR,
        notes: [{ id: 'a', tick: 0, durTick: 960, pitch: 60, vel: 90 }, { id: 'b', tick: 1920, durTick: 960, pitch: 62, vel: 90 }, { id: 'c', tick: 2880, durTick: 960, pitch: 64, vel: 90 }],
        bend: [{ tick: 0, value: 0 }, { tick: 1800, value: 0 }, { tick: 1920, value: 0.5 }, { tick: 2400, value: 1 }, { tick: 2700, value: 0 }],
    } },
    tracks: [{ id: 't', ref: 'n', name: 'Line', clips: [{ id: 'clip', sourceId: 's', startTick: 0, lengthTick: 2 * BAR, ...clip }] }],
} as Arrangement);
let minted = 0;
const mint = (prefix: string) => `${prefix}:${++minted}`;
const after = (before: Arrangement, verbs: Verb[]) => applyVerbs(before, verbs).next.sources!.s as MidiSource;
const bends = ({ bend }: MidiSource, ...ticks: number[]) => ticks.map((tick) => Math.round(stripAt(bend, tick) * 100) / 100 + 0);

describe('a note that is moved', () => {
    it('has its bend with it, and the way there, and leaves none behind', () => {
        const now = after(song(), moveNotes(song(), ['b'], BAR).verbs);
        expect(bends(now, BAR + 1860, BAR + 1920, BAR + 2400, BAR + 2700, BAR + 2880)).toEqual([0.25, 0.5, 1, 0, 0]);
        expect(bends(now, 1000, 1860, 1920, 2400, 2700)).toEqual([0, 0, 0, 0, 0]);
    });

    it('is as it was once the move is undone', () => {
        const before = song();
        const { next, inverse } = applyVerbs(before, moveNotes(before, ['b'], 480, 3).verbs);
        expect(applyVerbs(next, inverse).next).toEqual(before);
    });

    it('comes to rest where another was bent before', () => {
        const before = song();
        before.sources!.s = after(before, [{ kind: 'removeNote', noteId: 'b' }]);
        expect(bends(after(before, moveNotes(before, ['a'], 1920).verbs), 1920, 2400, 2700)).toEqual([0, 0, 0]);
    });

    it('bends no note that stays, and takes nothing from one', () => {
        // Onto the first, and out of a chord with one that stays.
        expect(bends(after(song(), moveNotes(song(), ['b'], -1920, 5).verbs), 0, 480, 960)).toEqual([0, 0, 0]);
        const chord = song();
        (chord.sources!.s as MidiSource).notes.push({ id: 'd', tick: 1920, durTick: 960, pitch: 67, vel: 90 });
        const now = after(chord, moveNotes(chord, ['b'], BAR).verbs);
        expect(bends(now, 1920, 2400, BAR + 2400)).toEqual([0.5, 1, 0]);
        // Moved together they are bent together.
        expect(bends(after(chord, moveNotes(chord, ['b', 'd'], BAR).verbs), 2400, BAR + 2400)).toEqual([0, 1]);
    });

    it('changes nothing of the bends when it only goes up or down', () => {
        expect(moveNotes(song(), ['b'], 0, 2).verbs.some(({ kind }) => kind === 'setSourceStrip')).toBe(false);
        expect(moveNotes(song(), ['a'], 100).verbs.some(({ kind }) => kind === 'setSourceStrip')).toBe(false);
    });

    it('goes round a loop with it', () => {
        const before = song({ round: BAR, lengthTick: 3 * BAR });
        const now = after(before, moveNotes(before, ['b', 'c'], 1440).verbs);
        // From beat 4 and a half: half a beat before the end, and the rest from the start on. The first note is there, so nothing is bent.
        expect(bends(now, 100, 400)).toEqual([0, 0]);
        const alone = song({ round: BAR, lengthTick: 3 * BAR });
        (alone.sources!.s as MidiSource).notes.splice(0, 1);
        const round = after(alone, moveNotes(alone, ['b', 'c'], 1440).verbs);
        expect(bends(round, 3360, 3839, 0, 200, 1000)).toEqual([0.5, 1, 1, 0.33, 0]);
        expect(bends(round, 1920, 2400)).toEqual([0, 0]);
    });
});

describe('a note that is copied', () => {
    it('is bent as the first one, which keeps its own', () => {
        const now = after(song(), copyNotes(song(), ['b'], BAR, 0, mint).verbs);
        expect(bends(now, 1920, 2400, 2700, BAR + 1860, BAR + 2400, BAR + 2700)).toEqual([0.5, 1, 0, 0.25, 1, 0]);
    });

    it('has the bend of a strip that was still pushed at the end', () => {
        const before = song();
        const source = before.sources!.s as MidiSource;
        source.notes = source.notes.slice(0, 2);
        source.bend = [{ tick: 0, value: 0 }, { tick: 2400, value: 0 }, { tick: 2880, value: 1 }];
        const now = after(before, copyNotes(before, ['b'], BAR, 0, mint).verbs);
        expect(bends(now, 2880, 3000, BAR + 1920, BAR + 2400, BAR + 2640)).toEqual([1, 0, 0, 0, 0.5]);
    });
});

describe('a note that is taken away', () => {
    it('leaves no bend for the next one that is put there', () => {
        const now = after(song(), eraseNotes(song(), { noteIds: ['b'] }).verbs);
        expect(bends(now, 1860, 1920, 2400, 2700)).toEqual([0, 0, 0, 0]);
        expect(eraseNotes(song(), { noteIds: ['a'] }).verbs).toHaveLength(1);
    });
});
