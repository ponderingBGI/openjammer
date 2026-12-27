/** Tracks put together: the lanes of a group lie under it, whatever is done to them, and every step can be taken back. */

import { describe, expect, it } from 'vitest';
import { groupsOf, groupTracks, hearsOthers, membersOf, placeTrack, removeTracks, ungroupTracks } from '../groups';
import type { Arrangement } from '../types';
import { applyVerbs, type Verb } from '../verbs';

const song = (...tracks: [id: string, into?: string][]): Arrangement => ({
    name: '', tempoBpm: 120, graph: { nodes: [], connections: [] },
    tracks: tracks.map(([id, into]) => ({ id, ref: id, clips: [], ...(into ? { into } : {}) })),
});
/** `kick<drums` for a track in a group, in the order of the lanes. */
const lanes = ({ tracks }: Arrangement) => tracks.map(({ id, into }) => (into ? `${id}<${into}` : id)).join(' ');
/** Do it, see that undo brings back what was, and say what it is now. */
function after(before: Arrangement, verbs: Verb[]): string {
    const { next, inverse } = applyVerbs(before, verbs);
    expect(lanes(applyVerbs(next, inverse).next)).toBe(lanes(before));
    return lanes(next);
}
const NEW = { id: 'new', ref: 'new', clips: [] };
const BAND = song(['kick', 'drums'], ['bass'], ['keys'], ['pad'], ['voice']);
const DRUMS = song(['bass'], ['drums'], ['kick', 'drums'], ['snare', 'drums'], ['keys']);

describe('a group of tracks', () => {
    it('is made where the first of them lies, and they lie under it', () => {
        const flat = song(['kick'], ['bass'], ['snare'], ['keys']);
        expect(after(flat, groupTracks(flat, ['snare', 'kick'], NEW))).toBe('new kick<new snare<new bass keys');
        expect(after(flat, groupTracks(flat, ['bass', 'keys'], NEW))).toBe('kick new bass<new keys<new snare');
        expect(groupTracks(flat, ['kick'], NEW)).toEqual([]);
    });

    it('takes a group in whole, and can be made inside one', () => {
        expect(after(DRUMS, groupTracks(DRUMS, ['bass', 'drums', 'kick'], NEW))).toBe('new bass<new drums<new kick<drums snare<drums keys');
        const three = song(['drums'], ['kick', 'drums'], ['snare', 'drums'], ['hat', 'drums']);
        expect(after(three, groupTracks(three, ['snare', 'hat'], NEW))).toBe('drums kick<drums new<drums snare<new hat<new');
        // One in a group and one that is not: the new one is in neither, and what is left empty goes.
        const one = song(['drums'], ['kick', 'drums'], ['bass']);
        expect(after(one, groupTracks(one, ['kick', 'bass'], NEW))).toBe('new kick<new bass<new');
    });

    it('takes in nothing that stands beside the song', () => {
        const beside: Arrangement = { ...DRUMS, tracks: [...DRUMS.tracks, { id: 'done', ref: 'done', clips: [], aside: true }] };
        expect(groupTracks(beside, ['keys', 'done'], NEW)).toEqual([]);
        expect(after(beside, groupTracks(beside, ['bass', 'keys', 'done'], NEW))).toBe('new bass<new keys<new drums kick<drums snare<drums done');
        expect(after(beside, placeTrack(beside, 'done', 'snare', 'drums'))).toBe('bass drums kick<drums done snare<drums keys');
    });

    it('leaves out an effect the tracks share, which plays nothing of its own', () => {
        const wet: Arrangement = { ...DRUMS, tracks: [...DRUMS.tracks, { id: 'room', ref: 'room', clips: [], shared: true }] };
        expect(groupTracks(wet, ['keys', 'room'], NEW)).toEqual([]);
        expect(after(wet, placeTrack(wet, 'room', 'snare', 'drums'))).toBe('bass drums kick<drums room snare<drums keys');
        expect(['drums', 'room', 'kick'].map((id) => hearsOthers(wet.tracks, id))).toEqual([true, true, false]);
    });

    it('is taken apart where it is', () => {
        expect(after(DRUMS, ungroupTracks(DRUMS, ['drums']))).toBe('bass kick snare keys');
        const deep = song(['all'], ['drums', 'all'], ['kick', 'drums'], ['bass', 'all']);
        expect(after(deep, ungroupTracks(deep, ['drums']))).toBe('all kick<all bass<all');
        expect(after(deep, ungroupTracks(deep, ['all', 'drums']))).toBe('drums kick<drums bass');
        expect(ungroupTracks(DRUMS, ['bass'])).toEqual([]);
    });

    it('goes with all that is in it, and when the last leaves it', () => {
        expect(after(DRUMS, removeTracks(DRUMS, ['drums']))).toBe('bass keys');
        expect(after(DRUMS, removeTracks(DRUMS, ['kick']))).toBe('bass drums snare<drums keys');
        expect(after(DRUMS, removeTracks(DRUMS, ['kick', 'snare']))).toBe('bass keys');
        expect(after(DRUMS, removeTracks(DRUMS, ['drums', 'kick']))).toBe('bass keys');
    });

    it('is moved whole, and takes in what is put in it', () => {
        expect(after(DRUMS, placeTrack(DRUMS, 'drums', undefined, undefined))).toBe('bass keys drums kick<drums snare<drums');
        expect(after(DRUMS, placeTrack(DRUMS, 'bass', 'snare', 'drums'))).toBe('drums kick<drums bass<drums snare<drums keys');
        expect(after(DRUMS, placeTrack(DRUMS, 'kick', 'bass', undefined))).toBe('kick bass drums snare<drums keys');
        expect(placeTrack(DRUMS, 'drums', 'snare', 'drums')).toEqual([]);
    });

    it('never goes into itself, and a song that says so is read all the same', () => {
        expect(() => applyVerbs(DRUMS, [{ kind: 'setTrackInto', trackId: 'drums', into: 'kick' }])).toThrow('into itself');
        const round = song(['a', 'b'], ['b', 'a'], ['c', 'gone']);
        expect(groupsOf(round.tracks, 'a')).toEqual(['b']);
        expect(groupsOf(round.tracks, 'c')).toEqual([]);
        expect(membersOf(BAND.tracks, 'drums')).toEqual([]);
    });

    it('returns fresh arrays from groupsOf and membersOf so caller mutations cannot poison caches', () => {
        const deep = song(['all'], ['drums', 'all'], ['kick', 'drums']);
        const first = groupsOf(deep.tracks, 'kick');
        expect(first).toEqual(['drums', 'all']);
        first.reverse();
        expect(groupsOf(deep.tracks, 'kick')).toEqual(['drums', 'all']);

        const members = membersOf(deep.tracks, 'all');
        expect(members.map((t) => t.id)).toEqual(['drums', 'kick']);
        members.pop();
        expect(membersOf(deep.tracks, 'all').map((t) => t.id)).toEqual(['drums', 'kick']);
    });
});
