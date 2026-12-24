import { describe, expect, it } from 'vitest';
import { normalizeArrangement } from '../normalize';
import { buildTempoMap, readTempos, tempoAt, tempoText, tidyTempos } from '../tempoMap';
import type { Arrangement, SongTempo } from '../types';
import { applyVerb } from '../verbs';

const BEAT = 960;
const at = (beat: number, bpm: number, glide?: true): SongTempo => ({ tick: beat * BEAT, bpm, ...(glide && { glide }) });
const song = (tempos?: SongTempo[]): Arrangement => normalizeArrangement({
    name: 'tempo', tempoBpm: tempos?.[0]!.bpm ?? 120, ...(tempos && { tempos }), ppq: BEAT,
    graph: { nodes: [{ ref: 'keys', type: 'keys' }], connections: [] },
    tracks: [{ id: 'a', ref: 'keys', name: 'Keys', clips: [] }],
});
const beats = (arr: Arrangement) => arr.tempos?.map(({ tick, bpm, glide }) => [tick / BEAT, Math.round(bpm * 100) / 100, ...(glide ? ['glides'] : [])]);

describe('the tempos of a song', () => {
    it('puts each on the whole frame the engine puts it on', () => {
        // The numbers of `core/oj-transport/src/tempo.rs`, whose glides these are.
        const frames = (...tempos: SongTempo[]) => buildTempoMap(song(tempos)).tempos.map(({ sample }) => sample);
        expect(frames(at(0, 120, true), at(4, 100, true), at(8, 160))).toEqual([0, 105_017, 195_258]);
        // Held, a beat at 120 is half a second.
        expect(frames(at(0, 120), at(4, 60), at(8, 120))).toEqual([0, 96_000, 288_000]);
    });

    it('is the tempo half of the way there in the middle of a glide', () => {
        const arr = song([at(0, 120), at(4, 120, true), at(8, 60)]);
        expect([0, 4, 6, 8, 20].map((beat) => tempoAt(arr, beat * BEAT))).toEqual([120, 120, 90, 60, 60]);
        expect(tempoAt(song(), 5 * BEAT)).toBe(120);
    });

    it('reads back what it writes for the engine, and leaves a map alone that says more', () => {
        const tempos = [at(0, 120), at(30, 120, true), at(32, 84.5)];
        const text = tempoText({ tempos, ppq: BEAT });
        expect(text).toBe('tempo 0 120; tempo 30 120 ->; tempo 32 84.5');
        expect(readTempos(text, BEAT)).toEqual(tempos);
        expect(readTempos('', BEAT)).toEqual([]);
        for (const more of ['tempo 0 120; meter 0 3/4', 'tempo 0 120 -> 90; tempo 4 100', 'tempo 0 120 frame=0', 'tempo 0 fast']) expect(readTempos(more, BEAT)).toBeNull();
        expect(tempoText(song())).toBe('');
    });

    it('keeps no tempo that changes nothing', () => {
        expect(tidyTempos([at(0, 120)])).toBeUndefined();
        expect(tidyTempos([at(0, 120), at(4, 120), at(8, 120, true)])).toBeUndefined();
        expect(tidyTempos([at(8, 90), at(0, 120), at(4, 120)])).toEqual([at(0, 120), at(8, 90)]);
        // One that a glide begins at, or ends on, is needed.
        expect(tidyTempos([at(0, 120), at(4, 120, true), at(8, 90), at(12, 90)])).toEqual([at(0, 120), at(4, 120, true), at(8, 90)]);
    });

    it('changes them as one step, and back', () => {
        const before = song();
        const { next, inverse } = applyVerb(before, { kind: 'setTempos', tempos: [at(0, 100), at(8, 100, true), at(12, 50)] });
        expect([next.tempoBpm, beats(next)]).toEqual([100, [[0, 100], [8, 100, 'glides'], [12, 50]]]);
        expect(applyVerb(next, inverse).next).toEqual(before);
        const flat = applyVerb(next, { kind: 'setTempos', tempos: [at(0, 90)] });
        expect(flat.next.tempoBpm).toBe(90);
        expect('tempos' in flat.next).toBe(false);
        expect(applyVerb(flat.next, flat.inverse).next).toEqual(next);
    });

    it('is faster as a whole when its tempo is set, and back', () => {
        const before = song([at(0, 100), at(8, 100, true), at(12, 50)]);
        const { next, inverse } = applyVerb(before, { kind: 'setTempo', tempoBpm: 120 });
        expect([next.tempoBpm, beats(next)]).toEqual([120, [[0, 120], [8, 120, 'glides'], [12, 60]]]);
        expect(applyVerb(next, inverse).next).toEqual(before);
    });
});

describe('room in a song that changes its tempo', () => {
    const slows = () => song([at(0, 120), at(8, 120, true), at(12, 60), at(16, 100)]);
    const shift = (kind: 'insertTime' | 'removeTime', beat: number, by: number, trackIds = ['a'], moveLocations = true) =>
        beats(applyVerb(slows(), { kind, atTick: beat * BEAT, durationTick: by * BEAT, trackIds, moveLocations }).next);

    it('takes the changes behind it along', () => {
        expect(shift('insertTime', 4, 4)).toEqual([[0, 120], [12, 120, 'glides'], [16, 60], [20, 100]]);
        expect(shift('insertTime', 16, 4)).toEqual([[0, 120], [8, 120, 'glides'], [12, 60], [20, 100]]);
        // Of one track alone, the song keeps its time.
        expect(shift('insertTime', 4, 4, ['a'], false)).toEqual([[0, 120], [8, 120, 'glides'], [12, 60], [16, 100]]);
    });

    it('holds the tempo it opens at, in the middle of a glide', () => {
        expect(shift('insertTime', 10, 4)).toEqual([[0, 120], [8, 120, 'glides'], [10, 90], [14, 90, 'glides'], [16, 60], [20, 100]]);
    });

    it('goes on at the tempo behind what was taken out', () => {
        expect(shift('removeTime', 4, 8)).toEqual([[0, 120], [4, 60], [8, 100]]);
        expect(shift('removeTime', 0, 16)).toBeUndefined();
        expect(applyVerb(slows(), { kind: 'removeTime', atTick: 0, durationTick: 16 * BEAT, trackIds: ['a'], moveLocations: true }).next.tempoBpm).toBe(100);
    });

    it('comes back whole', () => {
        const before = slows();
        for (const kind of ['insertTime', 'removeTime'] as const) {
            const { next, inverse } = applyVerb(before, { kind, atTick: 10 * BEAT, durationTick: 3 * BEAT, trackIds: ['a'], moveLocations: true });
            expect(applyVerb(next, inverse).next.tempos).toEqual(before.tempos);
        }
    });
});
