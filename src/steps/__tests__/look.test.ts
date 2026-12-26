/** Another moment is only looked at: what is played meanwhile goes by the cables of today. */

import { afterEach, beforeEach, expect, it } from 'vitest';
import { closePatch, openPatch, settled, type OpenPatch } from '../../core/__tests__/corePatch';
import { arrangementFromSong } from '../../core/coreSong';
import { docFromLines } from '../../core/protocol';
import { playedFrom } from '../../song/beginSong';
import { speakerLevel } from '../../core/audition';
import { useGraphStore } from '../../store/graphStore';
import { followToday, graphToday, lookAt, type Looked } from '../look';
import { emptyState } from '../state';

const plays = () => playedFrom('keys').map(({ instrument }) => instrument);
let open: OpenPatch;
beforeEach(async () => {
    open = await openPatch(['node keys keys.in', 'node old audio.poly', 'node lead audio.poly', 'wire keys.notes -> lead.notes', 'node out audio.out mute=1']);
});
afterEach(closePatch);

/** The project as it was: the keys played another card, and the one of today was not there. */
const then = (): Looked => {
    const patch = docFromLines(['node keys keys.in', 'node old audio.poly', 'wire keys.notes -> old.notes']);
    const state = { ...emptyState(), patch };
    return { at: 1, state, song: arrangementFromSong(state.song, { patch, tempoBpm: 120, timeSignature: [4, 4] }) };
};

it('is drawn as it was, and played as it is', () => {
    expect(plays()).toEqual(['lead']);
    lookAt(then());
    expect(useGraphStore.getState().nodes.has('lead')).toBe(false);
    expect(plays()).toEqual(['lead']);
    // A sound of the shelf is as loud as the speaker is now, and that is off.
    expect(speakerLevel()).toBe(0);
    lookAt(null);
    expect(useGraphStore.getState().nodes.has('lead')).toBe(true);
    expect(graphToday()).toBe(useGraphStore.getState());
});

it('is played by a cable that is drawn while they look', async () => {
    lookAt(then());
    const levels: number[] = [];
    const off = followToday(() => levels.push(speakerLevel()));
    await open.binding.applyEdit(() => ['set out.mute 0'], 'Set mute');
    await settled();
    off();
    // Who goes by what is there now is told, though nothing that is drawn changed.
    expect(levels.at(-1)).toBeGreaterThan(0);
    await open.binding.applyEdit(() => ['wire keys.notes -> old.notes', 'del lead'], 'Edit patch');
    await settled();
    expect(useGraphStore.getState().nodes.has('lead')).toBe(false);
    expect(plays()).toEqual(['old']);
});
