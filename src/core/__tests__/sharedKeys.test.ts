/** Two sounds under one keyboard, at once or one for each hand. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useDevices } from '../../midi/deviceStore';
import { MINILAB_3 } from '../../midi/minilab3';
import shipped from './fixtures/kinds';
import { patchAfter } from '../joins';
import { trackPatchLines } from '../coreSong';
import { docFromLines, type Kind } from '../protocol';
import { middleOf, sharedLines, underTheKeys, type Part } from '../sharedKeys';
import { emptySong } from '../../song/emptySong';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const model = (patch: readonly string[]) => ({ kinds: KINDS, patch: docFromLines([...patch]), layout: docFromLines([]) });
/** The keys play a synth, and a bass stands beside it. */
const BENCH = ['node keys keys.in', 'node synth audio.poly', 'node bass audio.voice', 'node out audio.out', 'wire synth.audio -> out.audio', 'wire bass.audio -> out.audio', 'wire keys.notes -> synth.notes'];
const TWO_HANDS: Part[] = [{ on: 'bass', high: 59 }, { on: 'synth', low: 60 }];

const after = (from: ReturnType<typeof model>, parts: readonly Part[]) => ({ ...from, patch: patchAfter(from.patch, sharedLines(from, new Set(), parts)!) });
/** Where the notes go, and what each card lets through. */
const notes = ({ patch }: ReturnType<typeof model>) => [...patch.wires].filter(([to]) => /\.(notes|input)$/.test(to)).map(([to, from]) => `${from} > ${to}`).sort();
const ranges = ({ patch }: ReturnType<typeof model>) => [...patch.nodes.values()].filter(({ kind }) => kind === 'note.range').map(({ sets }) => Object.fromEntries(sets));

describe('one keyboard for two sounds', () => {
    it('plays both at once, and touches no cable that stays: a held note goes on', () => {
        const lines = sharedLines(model(BENCH), new Set(), [{ on: 'synth' }, { on: 'bass' }])!;
        expect(lines).toContain('wire keys.notes -> bass.notes');
        expect(lines.join('\n')).not.toMatch(/unwire|synth\.notes/);
    });

    it('gives each hand its own, on a card that says which keys', () => {
        const split = after(model(BENCH), TWO_HANDS);
        expect(notes(split)).toEqual(['keys.notes > range.notes', 'keys.notes > range2.notes', 'range.notes > bass.notes', 'range2.notes > synth.notes']);
        expect(ranges(split)).toEqual([{ high: '59' }, { low: '60' }]);
        expect(underTheKeys(split, 'keys')).toEqual(['bass', 'synth']);
    });

    it('is split elsewhere, layered or one again without a card left over', () => {
        const split = after(model(BENCH), TWO_HANDS);
        const lower = after(split, [{ on: 'bass', high: 51 }, { on: 'synth', low: 52 }]);
        expect(ranges(lower)).toEqual([{ high: '51' }, { low: '52' }]);
        expect(notes(after(lower, [{ on: 'bass' }, { on: 'synth' }]))).toEqual(['keys.notes > bass.notes', 'keys.notes > synth.notes']);
        expect(notes(after(lower, [{ on: 'synth' }]))).toEqual(['keys.notes > synth.notes']);
    });

    it('brings an instrument that is not there, heard where the others are', () => {
        const strings = after(model(BENCH), [{ on: 'synth' }, { on: { kind: 'instrument.strings' } }]);
        expect(notes(strings)).toEqual(['keys.notes > strings.notes', 'keys.notes > synth.notes']);
        expect([...strings.patch.wires.values()].some((from) => from.startsWith('strings.'))).toBe(true);
    });

    it('leaves alone what something else plays', () => {
        expect(sharedLines(model([...BENCH, 'node steps note.steps', 'wire steps.notes -> bass.notes']), new Set(), TWO_HANDS)).toBeNull();
        expect(sharedLines(model(['node synth audio.poly', 'node bass audio.voice']), new Set(), TWO_HANDS)).toBeNull();
    });
});

describe('a split keyboard and the tracks of the song', () => {
    const song = { ...emptySong('Bass', 'bass'), tracks: [{ id: 'low', name: 'Bass', ref: 'bass', clips: [] }, { id: 'high', name: 'Synth', ref: 'synth', clips: [] }] };
    const kept = (from: ReturnType<typeof model>) => ({ ...from, patch: patchAfter(from.patch, trackPatchLines(song, from.patch, new Set(), undefined, KINDS).lines) });

    it('puts the track of each hand behind its card, so it holds what that hand played', () => {
        expect(notes(kept(after(model(BENCH), TWO_HANDS)))).toEqual([
            'high.notes > synth.notes', 'keys.notes > range.notes', 'keys.notes > range2.notes', 'low.notes > bass.notes', 'range.notes > low.input', 'range2.notes > high.input',
        ]);
    });

    it('is split elsewhere, or one again, and the tracks play on', () => {
        const split = kept(after(model(BENCH), TWO_HANDS));
        const lower = after(split, [{ on: 'bass', high: 51 }, { on: 'synth', low: 52 }]);
        expect(ranges(lower)).toEqual([{ high: '51' }, { low: '52' }]);
        expect(notes(after(lower, [{ on: 'synth' }]))).toEqual(['high.notes > synth.notes', 'keys.notes > high.input', 'low.notes > bass.notes']);
    });

    it('turns a card that stands behind its track, and puts no second in front of it', () => {
        const by = ['node keys keys.in', 'node low timeline.track', 'node part note.range low=60', 'node bass audio.voice', 'node synth audio.poly', 'wire keys.notes -> low.input', 'wire low.notes -> part.notes', 'wire part.notes -> bass.notes'];
        const split = after(model(by), TWO_HANDS);
        expect(ranges(split)).toEqual([{ high: '59' }, { low: '60' }]);
        expect(notes(split)).toEqual(['keys.notes > low.input', 'keys.notes > range.notes', 'low.notes > part.notes', 'part.notes > bass.notes', 'range.notes > synth.notes']);
    });
});

describe('the middle of a keyboard', () => {
    beforeEach(() => useDevices.setState({ library: [MINILAB_3], learned: {}, drawn: {} }));
    afterEach(() => useDevices.setState({ library: [] }));

    it('is a C among its own keys, and middle C where they are not known', () => {
        const middle = middleOf(model(['node keys midi.in name="Minilab3 MIDI"']), 'keys');
        expect(middle % 12).toBe(0);
        expect(middle).toBe(60);
        expect(middleOf(model(BENCH), 'keys')).toBe(60);
    });
});
