/** An effect comes out of its cable, which closes, and goes into another. */

import { describe, expect, it } from 'vitest';
import shipped from './fixtures/kinds';
import { patchAfter } from '../joins';
import { docFromLines, type Kind } from '../protocol';
import { looseLines, spliceLines } from '../takeOut';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const model = (...patch: string[]) => ({ kinds: KINDS, patch: patchAfter(docFromLines([]), patch), layout: docFromLines([]) });
const wires = (patch: string[], edit: (of: ReturnType<typeof model>) => string[]) => {
    const before = model(...patch);
    return [...patchAfter(before.patch, edit(before)).wires].map(([to, from]) => `${from} -> ${to}`).sort();
};

const CARDS = ['node keys keys.in', 'node chord note.chord', 'node piano audio.voice', 'node filter audio.filter', 'node reverb audio.reverb', 'node lfo ctl.lfo', 'node out audio.out', 'node ear audio.out'];
const CHAIN = [...CARDS, 'wire keys.notes -> piano.notes', 'wire piano.audio -> filter.audio', 'wire lfo.value -> filter.cutoff', 'wire filter.audio -> out.audio'];

describe('an effect taken out', () => {
    it('leaves the cable closed behind it, and keeps what turns its dials', () => {
        expect(wires(CHAIN, (of) => looseLines(of, 'filter'))).toEqual(['keys.notes -> piano.notes', 'lfo.value -> filter.cutoff', 'piano.audio -> out.audio']);
    });

    it('gives its sound to all that heard it, and to none twice', () => {
        const two = [...CHAIN, 'wire filter.audio -> ear.audio'];
        expect(wires(two, (of) => looseLines(of, 'filter'))).toContain('piano.audio -> ear.audio');
        expect(wires(two, (of) => looseLines(of, 'filter'))).toContain('piano.audio -> out.audio');
    });

    it('lets go of a cable that ends in it, or begins there', () => {
        expect(wires([...CARDS, 'wire piano.audio -> filter.audio'], (of) => looseLines(of, 'filter'))).toEqual([]);
        expect(wires([...CARDS, 'wire filter.audio -> out.audio'], (of) => looseLines(of, 'filter'))).toEqual([]);
    });

    it('is for effects alone, also those on notes', () => {
        for (const id of ['keys', 'piano', 'out', 'nobody']) expect(looseLines(model(...CHAIN), id), id).toEqual([]);
        const chords = [...CARDS, 'wire keys.notes -> chord.notes', 'wire chord.notes -> piano.notes'];
        expect(wires(chords, (of) => looseLines(of, 'chord'))).toEqual(['keys.notes -> piano.notes']);
    });
});

describe('an effect put into a cable', () => {
    it('takes its two ends', () => {
        expect(wires(CHAIN, (of) => spliceLines(of, 'reverb', 'out.audio'))).toEqual(['filter.audio -> reverb.audio', 'keys.notes -> piano.notes', 'lfo.value -> filter.cutoff', 'piano.audio -> filter.audio', 'reverb.audio -> out.audio']);
        expect(wires(CHAIN, (of) => spliceLines(of, 'chord', 'piano.notes'))).toContain('keys.notes -> chord.notes');
    });

    it('asks for nothing when the cable is gone, or it is in one by now', () => {
        expect(spliceLines(model(...CHAIN), 'reverb', 'ear.audio')).toEqual([]);
        expect(spliceLines(model(...CHAIN), 'filter', 'out.audio')).toEqual([]);
        expect(spliceLines(model(...CHAIN), 'piano', 'out.audio')).toEqual([]);
    });
});
