/** A song that changes its meter: where its bars lie, what the engine gets, and what words do to it. */

import { describe, expect, it } from 'vitest';
import { gridAt, snapTimeline } from '../../store/editingContextStore';
import { meterFrom, oneBar, oneMeter } from '../meterChanges';
import { normalizeArrangement } from '../normalize';
import { barsInSight } from '../rulerMarks';
import { mapText, readMap, tidyMeters } from '../tempoMap';
import { barEnd, barOf, barStart, barsOn, barToTick, formatBarBeat, inMeterAt, timebase } from '../time';
import type { Arrangement, SongMeter } from '../types';
import { applyVerb, applyVerbs } from '../verbs';

const BEAT = 960;
const BAR = 4 * BEAT;
/** A bar of 7/8. */
const SEVEN = 3.5 * BEAT;
const at = (beat: number, beats: number, unit = 4): SongMeter => ({ tick: beat * BEAT, beats, unit });
const song = (meters?: SongMeter[], starts: number[] = []): Arrangement => normalizeArrangement({
    name: 'meter', tempoBpm: 120, ppq: BEAT, ...(meters && { meters, timeSignature: [meters[0]!.beats, meters[0]!.unit] }),
    graph: { nodes: [{ ref: 'keys', type: 'keys' }], connections: [] },
    sources: { s: { id: 's', kind: 'midi', name: 'S', lengthTick: BAR, notes: [] } },
    tracks: [{ id: 'a', ref: 'keys', name: 'Keys', clips: starts.map((startTick, i) => ({ id: `c${i}`, sourceId: 's', startTick, lengthTick: BEAT })) }],
});
/** Two bars of 4/4, one of 7/8, then 3/4. */
const ODD = [at(0, 4), at(8, 7, 8), at(11.5, 3)];
const said = (arr: Arrangement) => arr.meters?.map(({ tick, beats, unit }) => `${tick / BEAT} ${beats}/${unit}`);
const starts = (arr: Arrangement) => arr.tracks[0]!.clips.map((clip) => clip.startTick);

describe('the bars of a song that changes its meter', () => {
    const tb = timebase(song(ODD));

    it('are as long as the meter there says, and count on', () => {
        expect([1, 2, 3, 4, 5].map((bar) => barToTick(tb, bar) / BEAT)).toEqual([0, 4, 8, 11.5, 14.5]);
        expect([0, 7.9, 8, 11.4, 11.5, 15].map((beat) => barOf(tb, beat * BEAT))).toEqual([1, 2, 3, 3, 4, 5]);
        expect([barStart(tb, 10 * BEAT), barEnd(tb, 10 * BEAT), barEnd(tb, 8 * BEAT)]).toEqual([8 * BEAT, 11.5 * BEAT, 8 * BEAT]);
        // In 7/8 an eighth is a beat.
        expect([8, 8.5, 11, 12.5].map((beat) => formatBarBeat(tb, beat * BEAT))).toEqual(['3.1', '3.2', '3.7', '4.2']);
    });

    it('take a place along by whole bars, and have one meter for how long something is', () => {
        expect(barsOn(tb, 5 * BEAT, 2) / BEAT).toBe(12.5);
        expect(barsOn(tb, 5 * BEAT, -1) / BEAT).toBe(1);
        expect(barToTick(inMeterAt(tb, 9 * BEAT), 3)).toBe(2 * SEVEN);
    });

    it('are drawn in their own length, with a number where the meter changes', () => {
        const seen = barsInSight(tb, 0, 160, 0.01, '1/4');
        expect(seen.map(({ tick, meter, numbered }) => [tick / BEAT, meter.beatsPerBar, numbered])).toEqual([
            [0, 4, true], [4, 4, true], [8, 7, true], [11.5, 3, true], [14.5, 3, true],
        ]);
    });

    it('snap a hand to their own grid, and to the line where the next begins', () => {
        const snap = (beat: number, unit: 'bar' | '1/4') => snapTimeline({ rawTick: beat * BEAT, ...gridAt(tb, unit, beat * BEAT), anchorTicks: [], pxPerTick: 0.1, mode: 'magnetic', target: 'grid' }).tick / BEAT;
        expect([snap(9, 'bar'), snap(10.6, 'bar'), snap(12.4, 'bar')]).toEqual([8, 11.5, 11.5]);
        expect([snap(12.4, '1/4'), snap(12.1, '1/4')]).toEqual([12.5, 12.5]);
        // The last half beat of the bar of seven ends at its line.
        expect(snap(11.4, '1/4')).toBe(11.5);
    });
});

describe('the meters of a song', () => {
    it('stand on bar lines of the one before, and none changes nothing', () => {
        expect(tidyMeters([at(0, 4)])).toBeUndefined();
        expect(tidyMeters([at(0, 4), at(8, 4)])).toBeUndefined();
        expect(tidyMeters([at(9, 3), at(0, 4)])).toEqual([at(0, 4), at(8, 3)]);
        expect(tidyMeters([at(0, 4), at(8, 3), at(8, 4), at(12, 5)])).toEqual([at(0, 4), at(12, 5)]);
    });

    it('go to the engine with the tempos, and come back', () => {
        const text = mapText(song(ODD));
        expect(text).toBe('tempo 0 120; meter 0 4/4; meter 8 7/8; meter 11.5 3/4');
        expect(readMap(text, BEAT)).toEqual({ tempos: [{ tick: 0, bpm: 120 }], meters: ODD });
        expect(mapText({ ...song(ODD), tempos: [{ tick: 0, bpm: 120 }, { tick: BAR, bpm: 90 }] })).toBe('tempo 0 120; tempo 4 90; meter 0 4/4; meter 8 7/8; meter 11.5 3/4');
        for (const more of ['tempo 0 120; meter 0 3/0', 'tempo 0 120; meter 0 3/7', 'tempo 0 120; meter 0 waltz']) expect(readMap(more, BEAT), more).toBeNull();
    });

    it('change as one step, and back', () => {
        const before = song();
        const { next, inverse } = applyVerb(before, { kind: 'setMeters', meters: [at(0, 3), at(6, 4)] });
        expect([next.timeSignature, said(next)]).toEqual([[3, 4], ['0 3/4', '6 4/4']]);
        expect(applyVerb(next, inverse).next).toEqual({ ...before, timeSignature: [4, 4] });
        const flat = applyVerb(next, oneMeter([5, 4]));
        expect([flat.next.timeSignature, flat.next.meters]).toEqual([[5, 4], undefined]);
        expect(applyVerb(flat.next, flat.inverse).next).toEqual(next);
        // The meter of the song is the one it begins in.
        const first = applyVerb(next, { kind: 'setTimeSignature', timeSignature: [2, 4] });
        expect(said(first.next)).toEqual(['0 2/4', '6 4/4']);
        expect(applyVerb(first.next, first.inverse).next).toEqual(next);
    });
});

describe('what words do to the meter', () => {
    it('change it from a bar on, up to where it changes next', () => {
        expect(said(applyVerb(song(), meterFrom(song(), 9 * BEAT, [3, 4])).next)).toEqual(['0 4/4', '8 3/4']);
        const odd = song(ODD, [0, 12 * BEAT]);
        const { next } = applyVerb(odd, meterFrom(odd, 5 * BEAT, [2, 4]));
        expect(said(next)).toEqual(['0 4/4', '4 2/4', '8 7/8', '11.5 3/4']);
        // What is in the song stays where it was.
        expect(starts(next)).toEqual(starts(odd));
    });

    it('make one bar shorter or longer, and what is behind it comes along', () => {
        const before = song(undefined, [0, BAR, 2 * BAR]);
        const shorter = applyVerbs(before, oneBar(before, BAR + BEAT, [7, 8]));
        expect(said(shorter.next)).toEqual(['0 4/4', '4 7/8', '7.5 4/4']);
        expect(starts(shorter.next)).toEqual([0, BAR, BAR + SEVEN]);
        const longer = applyVerbs(before, oneBar(before, 0, [5, 4]));
        expect(said(longer.next)).toEqual(['0 5/4', '5 4/4']);
        expect(starts(longer.next)).toEqual([0, 5 * BEAT, 9 * BEAT]);
        // As long as it was, nothing moves.
        const eighths = applyVerbs(before, oneBar(before, BAR, [8, 8]));
        expect([said(eighths.next), starts(eighths.next)]).toEqual([['0 4/4', '4 8/8', '8 4/4'], [0, BAR, 2 * BAR]]);
    });

    it('leave what changes behind such a bar on its own bar line', () => {
        const odd = song(ODD, [12 * BEAT]);
        const { next } = applyVerbs(odd, oneBar(odd, BAR, [2, 4]));
        expect(said(next)).toEqual(['0 4/4', '4 2/4', '6 7/8', '9.5 3/4']);
        expect(starts(next)).toEqual([10 * BEAT]);
        // The bar right before a change has nothing to go back to.
        const last = applyVerbs(odd, oneBar(odd, 8 * BEAT, [4, 4]));
        expect(said(last.next)).toEqual(['0 4/4', '12 3/4']);
    });

    it('take the meters along when time is put in or taken out', () => {
        const odd = song(ODD, [12 * BEAT]);
        const room = applyVerb(odd, { kind: 'insertTime', atTick: 0, durationTick: BAR, trackIds: ['a'], moveLocations: true });
        expect(said(room.next)).toEqual(['0 4/4', '12 7/8', '15.5 3/4']);
        expect(applyVerb(room.next, room.inverse).next).toEqual(odd);
        // The bar of seven goes.
        const cut = applyVerb(odd, { kind: 'removeTime', atTick: 8 * BEAT, durationTick: SEVEN, trackIds: ['a'], moveLocations: true });
        expect(said(cut.next)).toEqual(['0 4/4', '8 3/4']);
        expect(applyVerb(cut.next, cut.inverse).next).toEqual(odd);
    });
});
