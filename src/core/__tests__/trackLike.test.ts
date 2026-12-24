/** Another of a track: what it plays, where it is heard, and what of the song goes along. */

import { afterEach, describe, expect, it } from 'vitest';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useCoreRuntime } from '../coreRuntime';
import { docFromLines, type Kind } from '../protocol';
import { doubleTracks } from '../trackLike';
import shipped from './fixtures/kinds';

const KINDS = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));

const runtime = useCoreRuntime.getState();
afterEach(() => useCoreRuntime.setState(runtime, true));

const clip = (id: string, sourceId: string) => ({ id, sourceId, startTick: 0, lengthTick: 960 });
const PIANO: ArrangementTrack = {
    id: 'track-1', ref: 'piano', also: ['strings'], name: 'Piano', gainDb: -3, into: 'track-9', clips: [clip('clip-1', 'tune')],
    automation: [
        { id: 'lane-1', ref: 'piano:output:gain', param: 0, points: [{ tick: 0, value: -6 }] },
        { id: 'lane-2', ref: 'piano.room', param: 0, points: [{ tick: 0, value: 0.5 }] },
    ],
};
const SOUND: ArrangementTrack = { id: 'track-2', ref: 'track-2', name: 'Piano 2', clips: [clip('clip-2', 'take')] };

function song(...tracks: ArrangementTrack[]) {
    const patch = docFromLines(['node piano instrument.piano room=0.4 tone=-0.2', 'node filter audio.lowpass', 'node out audio.out', 'wire piano.audio -> filter.audio', 'wire filter.audio -> out.audio']);
    useCoreRuntime.setState({ binding: { session: { patch, kinds: KINDS } } as never });
    useArrangementStore.getState().setArrangement({
        name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, idCounter: 50, tracks,
        sources: { tune: { id: 'tune', kind: 'midi', notes: [] }, take: { id: 'take', kind: 'audio', assetId: 'a'.repeat(64) } },
    } as unknown as Arrangement);
}
const tracks = () => useArrangementStore.getState().arrangement!.tracks;

describe('another of a track', () => {
    it('has the same clips, the instrument as it is set now, and a name of its own, right under it, as one step of undo', () => {
        song(PIANO, SOUND);
        const [made] = doubleTracks(['track-1']);
        expect(tracks().map(({ id }) => id)).toEqual(['track-1', made, 'track-2']);
        const own = tracks()[1]!;
        expect(own).toMatchObject({ ref: made, name: 'Piano 3', voice: 'instrument.piano room=0.4 tone=-0.2', beside: 'track-1', gainDb: -3, into: 'track-9', clips: [{ sourceId: 'tune', startTick: 0 }] });
        expect(own.also).toBeUndefined();
        expect(own.clips[0]!.id).not.toBe('clip-1');
        useArrangementStore.getState().undo();
        expect(tracks().map(({ id }) => id)).toEqual(['track-1', 'track-2']);
    });

    it('has every curve again on what it has of its own, and none on what both are heard through', () => {
        song({ ...PIANO, automation: [...PIANO.automation!, { id: 'lane-3', ref: 'filter.cutoff', param: 0, points: [{ tick: 0, value: 800 }] }, { id: 'lane-4', ref: 'out.volume', param: 0, points: [{ tick: 0, value: 1 }] }] });
        const [made] = doubleTracks(['track-1']);
        expect(tracks()[1]!.automation).toMatchObject([
            { ref: `${made}:output:gain`, points: [{ tick: 0, value: -6 }] },
            { ref: 'piano-2.room', points: [{ tick: 0, value: 0.5 }] },
            { ref: 'filter-2.cutoff', points: [{ tick: 0, value: 800 }] },
        ]);
        expect(tracks()[1]!.called).toEqual({ piano: 'piano-2', filter: 'filter-2' });
        expect(tracks()[0]!.automation).toHaveLength(4);
        // Again at once, before the patch has the first: each has its own, also one like the one just made.
        const [again] = doubleTracks(['track-1']);
        expect(tracks().find(({ id }) => id === again)!.called).toEqual({ piano: 'piano-3', filter: 'filter-3' });
        const [third] = doubleTracks([made!]);
        const last = tracks().find(({ id }) => id === third)!;
        expect(last.called).toEqual({ 'piano-2': 'piano-4', 'filter-2': 'filter-4' });
        expect(last.automation!.map(({ ref }) => ref)).toEqual([`${third}:output:gain`, 'piano-4.room', 'filter-4.cutoff']);
    });

    it('needs no instrument for sounds, and there are as many as were asked for', () => {
        song(PIANO, SOUND);
        expect(doubleTracks(['track-1', 'track-2'])).toHaveLength(2);
        expect(tracks().map(({ name }) => name)).toEqual(['Piano', 'Piano 3', 'Piano 2', 'Piano 4']);
        expect(tracks()[3]!.voice).toBeUndefined();
        expect(doubleTracks(['nothing'])).toEqual([]);
    });
});
