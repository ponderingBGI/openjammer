import { describe, expect, it } from 'vitest';
import { evaluateAutomation } from '../automation';
import { normalizeArrangement } from '../normalize';
import { addSection, moveTime } from '../ops';
import { beginsAt, placesFor, sectionSpans } from '../sections';
import { goneTo } from '../shiftTime';
import { timebase } from '../time';
import type { Arrangement, AutomationLane, AutomationPoint, Location } from '../types';
import { applyVerb, applyVerbs } from '../verbs';

const BEAT = 960;
const BAR = 4 * BEAT;
/** Intro (one bar), Verse (two bars), Chorus (one bar): one clip under all of it, and one in each. */
const parts: Location[] = [
    { id: 'intro', name: 'Intro', kind: 'section', startTick: 0 },
    { id: 'verse', name: 'Verse', kind: 'section', startTick: BAR },
    { id: 'chorus', name: 'Chorus', kind: 'section', startTick: 3 * BAR },
];
const song = (over: { points?: AutomationPoint[]; interp?: AutomationLane['interp']; locations?: Location[] } = {}): Arrangement => normalizeArrangement({
    name: 'parts', tempoBpm: 120, ppq: BEAT, idCounter: 9,
    sources: { 'src:midi:m0': { id: 'src:midi:m0', kind: 'midi', name: 'Riff', lengthTick: 4 * BAR, notes: [] } },
    locations: over.locations ?? parts,
    graph: { nodes: [{ ref: 'keys', type: 'keys' }, { ref: 'bass', type: 'keys' }], connections: [] },
    tracks: [
        { id: 'a', ref: 'keys', name: 'Pad', clips: [{ id: 'long', sourceId: 'src:midi:m0', startTick: 0, lengthTick: 4 * BAR }], ...(over.points && { automation: [{ id: 'lane', ref: 'keys', param: 1, interp: over.interp ?? 'Linear', points: over.points }] }) },
        { id: 'b', ref: 'bass', name: 'Bass', clips: [
            { id: 'one', sourceId: 'src:midi:m0', startTick: 0, lengthTick: BAR },
            { id: 'two', sourceId: 'src:midi:m0', startTick: BAR, lengthTick: 2 * BAR },
            { id: 'three', sourceId: 'src:midi:m0', startTick: 3 * BAR, lengthTick: BAR },
        ] },
    ],
});
const carry = (arr: Arrangement, from: number, to: number, at: number, copy = false) => applyVerb(arr, { kind: 'moveTime', fromTick: from * BAR, toTick: to * BAR, atTick: at * BAR, ...(copy && { copy }), trackIds: ['a', 'b'], moveLocations: true });
const clips = (arr: Arrangement, track: number) => arr.tracks[track]!.clips.map((clip) => [clip.id, clip.startTick / BAR, clip.lengthTick / BAR, (clip.sourceStart ?? 0) / BAR]);
const names = (arr: Arrangement) => sectionSpans(arr.locations ?? [], 0).map(({ location, fromTick, toTick }) => [location.name, fromTick / BAR, toTick / BAR]);
const line = (arr: Arrangement, tick: number) => {
    const lane = arr.tracks[0]!.automation![0]!;
    return evaluateAutomation(lane.points, tick, lane.interp)!;
};

describe('a part of the song carried elsewhere', () => {
    it('takes its clips along, cuts what goes through it, and the rest closes up', () => {
        const { next } = carry(song(), 1, 3, 4);
        expect(clips(next, 1)).toEqual([['one', 0, 1, 0], ['three', 1, 1, 0], ['two', 2, 2, 0]]);
        expect(clips(next, 0)).toEqual([['long', 0, 1, 0], ['long.split', 1, 1, 3], ['long.split#2', 2, 2, 1]]);
        expect(names(next).map(([name, from]) => [name, from])).toEqual([['Intro', 0], ['Chorus', 1], ['Verse', 2]]);
    });

    it('leaves a section that ends where it begins alone, as a file written by hand may have one', () => {
        const empty: Location = { id: 'none', name: 'None', kind: 'section', startTick: 0, endTick: 0 };
        expect(carry(song({ locations: [empty, ...parts] }), 1, 3, 4).next.locations).toContainEqual(empty);
    });

    it('goes to the front as well', () => {
        const { next } = carry(song(), 3, 4, 0);
        expect(clips(next, 1)).toEqual([['three', 0, 1, 0], ['one', 1, 1, 0], ['two', 2, 2, 0]]);
        expect(names(next).slice(0, 2)).toEqual([['Chorus', 0, 1], ['Intro', 1, 2]]);
    });

    it('is put in once more, under the same name, and what is there stays', () => {
        const { next } = carry(song(), 1, 3, 4, true);
        expect(clips(next, 1)).toEqual([['one', 0, 1, 0], ['two', 1, 2, 0], ['three', 3, 1, 0], ['two.split', 4, 2, 0]]);
        expect(names(next).map(([name, from]) => [name, from])).toEqual([['Intro', 0], ['Verse', 1], ['Chorus', 3], ['Verse', 4]]);
        expect(names(carry(song(), 1, 3, 1, true).next).slice(1, 3)).toEqual([['Verse', 1, 3], ['Verse', 3, 5]]);
    });

    it('leaves music without a name without one', () => {
        // The first bar has none: the verse in front of it still ends where it ends.
        const { next } = carry(song({ locations: parts.slice(1) }), 1, 3, 0);
        expect(names(next).slice(0, 2)).toEqual([['Verse', 0, 2], ['Chorus', 3, 3 + 1 / BAR]]);
    });

    it('gives a line the values it had there', () => {
        const before = song({ points: [{ tick: 0, value: 0 }, { tick: 4 * BAR, value: 400 }] });
        const { next } = carry(before, 1, 3, 4);
        const was = (bar: number) => (bar < 1 ? bar : bar < 2 ? bar + 2 : bar - 1);
        for (const bar of [0, 0.5, 1.001, 1.5, 2.001, 2.5, 3.5]) expect(line(next, bar * BAR)).toBeCloseTo(was(bar) * 100, 0);
        // One that never moves has nothing to say.
        expect(carry(song({ points: [{ tick: 0, value: 7 }] }), 1, 3, 4).next.tracks[0]!.automation![0]!.points).toEqual([{ tick: 0, value: 7 }]);
    });

    it('takes a stepping line along', () => {
        const { next } = carry(song({ interp: 'Discrete', points: [{ tick: 0, value: 1 }, { tick: BAR, value: 2 }, { tick: 3 * BAR, value: 3 }] }), 1, 3, 4);
        expect(next.tracks[0]!.automation![0]!.points).toEqual([{ tick: 0, value: 1 }, { tick: BAR, value: 3 }, { tick: 2 * BAR, value: 2 }, { tick: 4 * BAR, value: 3 }]);
    });

    it('has a loop on it go along, and one round several of them stay', () => {
        const loop = (startTick: number, endTick: number): Location => ({ id: 'loop', name: 'Loop', kind: 'loop', startTick, endTick });
        const where = (arr: Arrangement) => arr.locations!.filter(({ kind }) => kind === 'loop').map(({ startTick, endTick }) => [startTick / BAR, endTick! / BAR])[0];
        expect(where(carry(song({ locations: [...parts, loop(BAR, 3 * BAR)] }), 1, 3, 4).next)).toEqual([2, 4]);
        expect(where(carry(song({ locations: [...parts, loop(0, 2 * BAR)] }), 1, 3, 0).next)).toEqual([0, 2]);
    });

    it('keeps what plays in the music it was in', () => {
        const { next, inverse } = carry(song(), 1, 3, 4);
        expect([0.5, 1, 2.5, 3.5, 9].map((bar) => goneTo(next, bar * BAR) / BAR)).toEqual([0.5, 2, 3.5, 1.5, 9]);
        const back = applyVerb(next, inverse).next;
        expect([0.5, 2, 3.5, 1.5].map((bar) => goneTo(back, bar * BAR) / BAR)).toEqual([0.5, 1, 2.5, 3.5]);
    });

    it('is undone to the last point, and done again', () => {
        const locations: Location[] = [...parts, { id: 'hit', name: 'Hit', kind: 'mark', startTick: 2 * BAR }, { id: 'fixed', name: 'Fixed', kind: 'mark', startTick: 2 * BAR, locked: true }, { id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 2 * BAR }];
        for (const interp of ['Linear', 'Discrete'] as const) for (const copy of [false, true]) {
            const before = song({ locations, interp, points: [{ tick: BEAT, value: 10 }, { tick: 6 * BEAT, value: 700 }, { tick: 13 * BEAT, value: 40 }] });
            for (let from = 0; from < 4; from++) for (let to = from + 1; to <= 4; to++) for (let at = 0; at <= 5; at++) {
                const { next, inverse } = carry(before, from, to, at, copy);
                const undo = applyVerb(next, inverse);
                expect(undo.next).toEqual(before);
                expect(applyVerb(undo.next, undo.inverse).next).toEqual(next);
            }
        }
    });

    it('leaves a track it is not asked for', () => {
        const before = song();
        const { next } = applyVerb(before, { kind: 'moveTime', fromTick: BAR, toTick: 3 * BAR, atTick: 4 * BAR, trackIds: ['b'], moveLocations: false });
        expect(next.tracks[0]).toBe(before.tracks[0]!);
        expect(next.locations).toBe(before.locations!);
    });
});

describe('the places a section can go to', () => {
    const end = 4 * BAR;
    const spans = sectionSpans(parts, end);
    const verse = spans[1]!;
    const tb = timebase(song());

    it('are between the others and at both ends', () => {
        expect(placesFor(spans, verse, end, tb).map((tick) => tick / BAR)).toEqual([0, 1, 4]);
        expect(placesFor(spans, verse, end, tb, true).map((tick) => tick / BAR)).toEqual([0, 1, 3, 4]);
    });

    it('are the bars where nothing has a name', () => {
        const some = sectionSpans(parts.slice(1), 6 * BAR).map((span) => (span.location.id === 'chorus' ? { ...span, toTick: 4 * BAR } : span));
        expect(placesFor(some, some[0]!, 6 * BAR, tb).map((tick) => tick / BAR)).toEqual([0, 1, 4, 5, 6]);
    });

    it('are the bar lines of a song that changes its meter', () => {
        const some = spans.slice(0, 1).map((span) => ({ ...span, toTick: BAR }));
        const odd = timebase({ ...song(), meters: [{ tick: 0, beats: 4, unit: 4 }, { tick: BAR, beats: 3, unit: 4 }] });
        expect(placesFor(some, some[0]!, BAR + 6 * BEAT, odd).map((tick) => tick / BEAT)).toEqual([0, 7, 10]);
    });

    it('begin where the song has closed up behind it', () => {
        expect(beginsAt(verse, end) / BAR).toBe(2);
        expect(beginsAt(verse, end, true) / BAR).toBe(4);
        expect(beginsAt(verse, 0) / BAR).toBe(0);
    });
});

describe('a stretch that gets a name', () => {
    const named = (from: number, to: number, locations = parts, name?: string) => applyVerbs(song({ locations }), addSection(song({ locations }), from * BAR, to * BAR, () => 'new', name).verbs).next;

    it('is a section for as long as it is', () => {
        expect(names(named(1, 2, [], 'Bridge'))).toEqual([['Bridge', 1, 2]]);
        expect(names(named(1, 2, []))).toEqual([['Section 1', 1, 2]]);
    });

    it('takes its place among those that are there', () => {
        expect(names(named(2, 3)).slice(0, 3)).toEqual([['Intro', 0, 1], ['Verse', 1, 2], ['Section 4', 2, 3]]);
        expect(names(named(0, 2)).slice(0, 2)).toEqual([['Section 4', 0, 2], ['Verse', 2, 3]]);
        expect(names(named(1, 4)).map(([name]) => name)).toEqual(['Intro', 'Section 4']);
    });

    it('goes back with undo', () => {
        const before = song();
        const { next, inverse } = applyVerb(before, { kind: 'compound', verbs: addSection(before, BAR / 2, 3.5 * BAR, () => 'new').verbs });
        expect(applyVerb(next, inverse).next).toEqual(before);
    });
});

describe('asked for as an operation', () => {
    it('means the whole song when no tracks are named, and leaves a song to compare with', () => {
        const before = song();
        const beside = { ...before, tracks: before.tracks.map((track, index) => (index ? track : { ...track, aside: true as const })) };
        expect(moveTime(beside, BAR, 3 * BAR, 4 * BAR).verbs).toEqual([{ kind: 'moveTime', fromTick: BAR, toTick: 3 * BAR, atTick: 4 * BAR, trackIds: ['b'], moveLocations: true }]);
    });

    it('goes nowhere inside itself', () => {
        expect(moveTime(song(), BAR, 3 * BAR, 2 * BAR).rejected).toBeTruthy();
        expect(moveTime(song(), BAR, 3 * BAR, BAR).verbs).toEqual([]);
    });
});

describe('the meters of a part carried elsewhere', () => {
    /** The verse, bars 2 and 3, is one long bar of 5/4 and one of 3/4. */
    const odd = (): Arrangement => ({ ...song(), timeSignature: [4, 4], meters: [{ tick: 0, beats: 4, unit: 4 }, { tick: BAR, beats: 5, unit: 4 }, { tick: BAR + 5 * BEAT, beats: 3, unit: 4 }, { tick: 3 * BAR, beats: 4, unit: 4 }] });
    const meters = (arr: Arrangement) => arr.meters?.map(({ tick, beats, unit }) => `${tick / BEAT} ${beats}/${unit}`);

    it('go along, and come back', () => {
        const { next, inverse } = carry(odd(), 1, 3, 4);
        expect(meters(next)).toEqual(['0 4/4', '8 5/4', '13 3/4', '16 4/4']);
        expect(applyVerb(next, inverse).next).toEqual(odd());
    });

    it('begin the song where the part does', () => {
        const { next, inverse } = carry(odd(), 1, 3, 0);
        expect(meters(next)).toEqual(['0 5/4', '5 3/4', '8 4/4']);
        expect(next.timeSignature).toEqual([5, 4]);
        expect(applyVerb(next, inverse).next).toEqual(odd());
    });

    it('are there twice with a copy', () => {
        expect(meters(carry(odd(), 1, 3, 4, true).next)).toEqual(['0 4/4', '4 5/4', '9 3/4', '12 4/4', '16 5/4', '21 3/4', '24 4/4']);
    });
});

describe('a part carried elsewhere in a song that changes its tempo', () => {
    // Slows down over the chorus, and the verse is faster.
    const slows = (): Arrangement => ({ ...song(), tempoBpm: 120, tempos: [{ tick: 0, bpm: 120 }, { tick: BAR, bpm: 140 }, { tick: 3 * BAR, bpm: 120, glide: true }, { tick: 4 * BAR, bpm: 60 }] });
    const tempos = (arr: Arrangement) => arr.tempos?.map(({ tick, bpm, glide }) => [Math.round((tick / BAR) * 100) / 100, Math.round(bpm), ...(glide ? ['glides'] : [])]);

    it('takes its tempo along, and an undo brings each back', () => {
        const { next, inverse } = carry(slows(), 1, 3, 4);
        expect(tempos(next)).toEqual([[0, 120], [1, 120, 'glides'], [2, 60], [2, 140], [4, 60]]);
        expect(applyVerb(next, inverse).next).toEqual(slows());
        expect(tempos(carry(slows(), 1, 3, 0).next)).toEqual([[0, 140], [2, 120], [3, 120, 'glides'], [4, 60]]);
    });

    it('cuts a glide it ends in where that had come to', () => {
        const long: Arrangement = { ...song(), tempoBpm: 120, tempos: [{ tick: 0, bpm: 120, glide: true }, { tick: 4 * BAR, bpm: 60 }] };
        const { next } = carry(long, 1, 2, 0);
        expect(tempos(next)).toEqual([[0, 105, 'glides'], [1, 90], [1, 120, 'glides'], [2, 105], [2, 90, 'glides'], [4, 60]]);
    });

    it('is there twice at its own tempo', () => {
        expect(tempos(carry(slows(), 3, 4, 1, true).next)).toEqual([[0, 120], [1, 120, 'glides'], [2, 60], [2, 140], [4, 120, 'glides'], [5, 60]]);
    });
});
