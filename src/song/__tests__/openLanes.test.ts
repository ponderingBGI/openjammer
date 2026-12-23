import { describe, expect, it } from 'vitest';
import { emptyOverlay, projectGraph } from '../../core/projection';
import { docFromLines, emptyDoc, type Kind } from '../../core/protocol';
import shipped from '../../core/__tests__/fixtures/kinds.json';
import { openLanes, playerOf } from '../beginSong';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const lanes = (...patch: string[]) => openLanes(projectGraph({ kinds: KINDS, patch: docFromLines(patch), layout: emptyDoc() }, emptyOverlay())).map(({ instrument, name }) => [instrument, name]);

describe('the lane of an instrument that has no track yet', () => {
    it('is called what the instrument is called', () => {
        expect(lanes('node keys keys.in', 'node bass audio.voice', 'wire keys.notes -> bass.notes')).toEqual([['bass', 'Bass']]);
    });

    it('is called after what sounds where a node on the way only passes the notes on', () => {
        expect(lanes(
            'node keys keys.in', 'node low note.range high=59', 'node high note.range low=60', 'node bass audio.voice', 'node bell audio.voice',
            'wire keys.notes -> low.notes', 'wire keys.notes -> high.notes', 'wire low.notes -> bass.notes', 'wire high.notes -> bell.notes',
        )).toEqual([['low', 'Bass + Bell']]);
        expect(lanes('node keys keys.in', 'node low note.range', 'wire keys.notes -> low.notes')).toEqual([['low', 'Low']]);
    });
});

describe('the lane of an instrument that is hit by hand', () => {
    const graph = (...patch: string[]) => projectGraph({ kinds: KINDS, patch: docFromLines(patch), layout: emptyDoc() }, emptyOverlay());

    it('is that of the keyboard that plays it', () => {
        const played = graph('node keys keys.in', 'node kit audio.drums', 'wire keys.notes -> kit.notes');
        expect(playerOf('kit', played)).toBe('keys');
        expect(openLanes(played, ['kit', 'keys']).map(({ keys, instrument }) => [keys, instrument])).toEqual([['keys', 'kit']]);
    });

    it('is its own under a keyboard that plays another instrument too: the hand hits only the kit', () => {
        const both = graph('node keys keys.in', 'node bass audio.voice', 'node kit audio.drums', 'wire keys.notes -> bass.notes', 'wire keys.notes -> kit.notes');
        expect(playerOf('kit', both)).toBe('kit');
        expect(openLanes(both, ['kit']).map(({ keys, name }) => [keys, name])).toEqual([['keys', 'Bass + Kit'], ['kit', 'Kit']]);
    });

    it('is its own when nothing else plays it', () => {
        const alone = graph('node keys keys.in', 'node bass audio.voice', 'wire keys.notes -> bass.notes', 'node kit audio.drums');
        expect(playerOf('kit', alone)).toBe('kit');
        expect(openLanes(alone, ['kit', 'gone']).map(({ keys, instrument, name }) => [keys, instrument, name])).toEqual([['keys', 'bass', 'Bass'], ['kit', 'kit', 'Kit']]);
    });
});
