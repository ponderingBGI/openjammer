import { describe, expect, it } from 'vitest';
import { evaluateAutomation, outputStageRefs } from '../automation';
import { fadedOut } from '../fadeOut';
import type { Arrangement, ArrangementTrack, AutomationLane } from '../types';
import { applyVerbs } from '../verbs';

const BAR = 3840;
const clip = (id: string) => ({ id, sourceId: 'tune', startTick: 0, lengthTick: 8 * BAR, offsetTick: 0 });
const track = (id: string, more: Partial<ArrangementTrack> = {}): ArrangementTrack => ({ id, ref: id, clips: [clip(`${id}-1`)], ...more });
const song = (...tracks: ArrangementTrack[]): Arrangement => ({
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], sampleRate: 48_000, blockSize: 256,
    graph: { nodes: [], connections: [] }, tracks, sources: { tune: { id: 'tune', kind: 'midi', notes: [], lengthTick: 8 * BAR } },
} as unknown as Arrangement);
let next = 0;
const mint = () => `new-${++next}`;
const faded = (before: Arrangement) => applyVerbs(before, fadedOut(before, mint)).next;
const lineOf = (now: Arrangement, id: string) => now.tracks.find((one) => one.id === id)?.automation?.[0];
const levels = (lane: AutomationLane | undefined, ...bars: number[]) => bars.map((bar) => evaluateAutomation(lane!.points, bar * BAR, lane!.interp));

describe('the song fades out', () => {
    it('over its last four bars, each track from its own level, and once more it is the same', () => {
        const once = faded(song(track('bass', { gainDb: -3 }), track('lead')));
        expect(levels(lineOf(once, 'bass'), 0, 4, 6, 7, 8)).toEqual([-3, -3, -9, -15, -60]);
        expect(levels(lineOf(once, 'lead'), 4, 6)).toEqual([0, -6]);
        expect(faded(once).tracks).toEqual(once.tracks);
    });

    it('with a group as one, and without what nothing lies on or what stands beside the song', () => {
        const now = faded(song(track('band', { clips: [] }), track('bass', { into: 'band' }), track('live', { clips: [] }), track('room', { clips: [], shared: true }), track('hit', { aside: true })));
        expect(now.tracks.filter((one) => one.automation?.length).map(({ id }) => id)).toEqual(['band']);
    });

    it('a line already there is as it was up to the fade', () => {
        const { gain } = outputStageRefs({ ref: 'bass' });
        const lane = (more: Partial<AutomationLane>): AutomationLane => ({ id: 'own', ref: gain, param: 0, points: [{ tick: 0, value: -10 }, { tick: 2 * BAR, value: -2 }], ...more });
        const heard = (more: Partial<AutomationLane>) => levels(lineOf(faded(song(track('bass', { automation: [lane(more)] }))), 'bass'), 0, 1, 3, 4, 6, 8);
        expect(heard({ interp: 'Linear' })).toEqual([-10, -6, -2, -2, -8, -60]);
        expect(heard({ interp: 'Discrete' })).toEqual([-10, -10, -2, -2, -8, -60]);
        expect(heard({ interp: 'Linear', state: 'Off' })).toEqual([0, 0, 0, 0, -6, -60]);
    });
});
