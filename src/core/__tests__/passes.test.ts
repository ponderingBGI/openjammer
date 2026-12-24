/** What only passes a signal on: seen through, and closed behind when it goes. */

import { describe, expect, it } from 'vitest';
import shipped from './fixtures/kinds.json';
import { patchAfter } from '../joins';
import { handLines } from '../keyboardInHand';
import { closedLines, effectOf, noteEffectOf, notesInto, notesReach, wiresOut } from '../passes';
import { docFromLines, type Kind } from '../protocol';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const model = (...patch: string[]) => ({ kinds: KINDS, patch: patchAfter(docFromLines([]), patch), layout: docFromLines([]) });
const closed = (patch: string[], gone: string[], pulled: string[] = []) => closedLines(model(...patch), new Set(gone), new Set(pulled));

/** A piano through a chorus and a reverb, with chords for one finger. */
const CHAIN = [
    'node keys keys.in', 'node chord note.chord', 'node piano audio.voice', 'node filter audio.filter', 'node reverb audio.reverb', 'node out audio.out',
    'wire keys.notes -> chord.notes', 'wire chord.notes -> piano.notes', 'wire piano.audio -> filter.audio', 'wire filter.audio -> reverb.audio', 'wire reverb.audio -> out.audio',
];

describe('what passes a signal on', () => {
    it('is an effect for sound or for notes, and no instrument and no track', () => {
        for (const id of ['audio.reverb', 'audio.filter', 'audio.gain']) expect(effectOf(KINDS.get(id)), id).toBeDefined();
        // A duck listens to another sound beside the one that goes through it; what adds two up has none that does.
        expect(effectOf(KINDS.get('audio.duck'))?.in.name).toBe('audio');
        expect(effectOf(KINDS.get('audio.mix'))).toBeUndefined();
        for (const id of ['note.chord', 'note.arp', 'note.range']) expect(noteEffectOf(KINDS.get(id)), id).toBeDefined();
        for (const id of ['audio.voice', 'audio.out', 'timeline.track', 'keys.in']) {
            expect(effectOf(KINDS.get(id)), id).toBeUndefined();
            expect(noteEffectOf(KINDS.get(id)), id).toBeUndefined();
        }
    });

    it('is seen through on the way to what plays', () => {
        const { patch } = model(...CHAIN);
        expect(notesReach(wiresOut(patch), 'keys')).toEqual({ on: new Set(['chord']), ends: new Set(['piano']) });
        expect(notesInto({ patch }, 'piano')).toBe('chord.notes');
        // A ring of them ends the search.
        const ring = model('node a note.arp', 'node b note.arp', 'wire a.notes -> b.notes', 'wire b.notes -> a.notes').patch;
        expect(notesReach(wiresOut(ring), 'a').ends.size).toBe(0);
        expect(notesInto({ patch: ring }, 'a')).toMatch(/^[ab]\.notes$/);
    });

    it('comes along when the keyboard changes hands', () => {
        const two = model(...CHAIN, 'node bass audio.poly');
        expect(handLines(two, 'keys', 'piano')).toEqual([]);
        expect(handLines(two, 'keys', 'bass')).toEqual(expect.arrayContaining(['unwire chord.notes', 'wire keys.notes -> bass.notes']));
        const there = { ...two, patch: patchAfter(two.patch, handLines(two, 'keys', 'bass')) };
        expect(handLines(there, 'keys', 'piano')).toEqual(expect.arrayContaining(['wire keys.notes -> chord.notes']));
    });
});

describe('a cable whose effect goes', () => {
    it('closes, for one and for two in a row, for sound and for notes', () => {
        expect(closed(CHAIN, ['reverb'])).toEqual(['unwire out.audio', 'wire filter.audio -> out.audio']);
        expect(closed(CHAIN, ['filter', 'reverb'])).toEqual(['unwire out.audio', 'wire piano.audio -> out.audio']);
        expect(closed(CHAIN, ['chord'])).toEqual(['unwire piano.notes', 'wire keys.notes -> piano.notes']);
    });

    it('closes to everything that heard it', () => {
        expect(closed([...CHAIN, 'node tape audio.gain', 'wire filter.audio -> tape.audio'], ['filter'])).toEqual(['unwire reverb.audio', 'wire piano.audio -> reverb.audio', 'unwire tape.audio', 'wire piano.audio -> tape.audio']);
    });

    it('stays open where an instrument goes, a cable was taken as well, or nothing went in', () => {
        expect(closed(CHAIN, ['piano'])).toEqual([]);
        expect(closed(CHAIN, ['reverb'], ['reverb.audio'])).toEqual([]);
        expect(closed(CHAIN, ['reverb'], ['out.audio'])).toEqual([]);
        expect(closed(['node reverb audio.reverb', 'node out audio.out', 'wire reverb.audio -> out.audio'], ['reverb'])).toEqual([]);
    });

    it('is not doubled where the sound without the effect is heard there already', () => {
        const beside = [
            'node a audio.sine', 'node reverb audio.reverb', 'node add audio.mix', 'node out audio.out',
            'wire a.audio -> reverb.audio', 'wire a.audio -> add.a', 'wire reverb.audio -> add.b', 'wire add.audio -> out.audio',
        ];
        expect(closed(beside, ['reverb'])).toEqual([]);
    });
});
