/** Clips that go to another lane: which take none, and what a clip goes through there. */
import { describe, expect, it } from 'vitest';
import { captureCutBuffer } from '../../store/clipboardStore';
import { emptySelection } from '../../store/editingContextStore';
import { duplicateClips, moveClips, pasteCutBuffer } from '../ops';
import { lanesDown } from '../stretch';
import type { Arrangement, ArrangementClip, ArrangementTrack } from '../types';
import { applyVerbs, type Verb } from '../verbs';

const clip = (id: string, more: Partial<ArrangementClip> = {}): ArrangementClip => ({ id, sourceId: 's', startTick: 0, lengthTick: 960, ...more });
const track = (id: string, clips: ArrangementClip[], more: Partial<ArrangementTrack> = {}): ArrangementTrack => ({ id, ref: id, clips, ...more });
const song: Arrangement = {
    name: 'Lanes', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: { s: { id: 's', name: 'S', kind: 'midi', lengthTick: 960, notes: [] } },
    tracks: [track('one', [clip('a', { through: ['verb'] })]), track('two', [clip('b')]), track('hall', [], { shared: true })],
};
let made = 0;
const mint = (prefix: string) => `${prefix}-${++made}`;
const after = (verbs: Verb[]) => {
    const { next, inverse } = applyVerbs(song, verbs);
    expect(applyVerbs(next, inverse).next).toEqual(song);
    return Object.fromEntries(next.tracks.map(({ id, clips }) => [id, clips.map(({ startTick, through }) => [startTick, through])]));
};

describe('a clip on another lane', () => {
    it('goes through an effect like its own there, moved, copied or pasted, and undo gives it back its own', () => {
        expect(after(moveClips(song, ['a'], 960, { toTrackId: 'two' }).verbs)).toMatchObject({ one: [], two: [[0, undefined], [960, ['verb_on_two']]] });
        expect(after(moveClips(song, ['a'], 960).verbs).one).toEqual([[960, ['verb']]]);
        expect(after(duplicateClips(song, ['a'], 960, mint, 'two').verbs).two).toContainEqual([960, ['verb_on_two']]);
        expect(after(duplicateClips(song, ['a'], 960, mint).verbs).one).toContainEqual([960, ['verb']]);
        const held = captureCutBuffer(song, { ...emptySelection(), clipIds: ['a'] })!;
        const paste = (to: string) => after(pasteCutBuffer(song, held, { atTick: 1920, targetTrackIds: [to], mint }).verbs)[to];
        expect(paste('two')).toContainEqual([1920, ['verb_on_two']]);
        expect(paste('one')).toContainEqual([1920, ['verb']]);
    });

    it('does not land where an effect plays the sound of others', () => {
        expect(after(moveClips(song, ['a', 'b'], 960, { toTrackId: 'two' }).verbs)).toMatchObject({ one: [[960, ['verb']]], two: [[960, undefined]], hall: [] });
        expect(after(duplicateClips(song, ['b'], 960, mint, 'hall').verbs).hall).toEqual([]);
        expect(lanesDown(song, { fromTick: 0, toTick: 960, trackIds: ['two'] }, 1)).toBeUndefined();
        expect(lanesDown(song, { fromTick: 0, toTick: 960, trackIds: ['one'] }, 1)).toEqual(['two']);
    });
});
