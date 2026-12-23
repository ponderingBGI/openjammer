import { describe, expect, it } from 'vitest';
import { emptyOverlay, projectGraph } from '../../core/projection';
import { docFromLines, emptyDoc, type Kind } from '../../core/protocol';
import shipped from '../../core/__tests__/fixtures/kinds.json';
import { openLanes } from '../beginSong';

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
        )).toEqual([['low', 'Bass'], ['high', 'Bell']]);
        expect(lanes('node keys keys.in', 'node low note.range', 'wire keys.notes -> low.notes')).toEqual([['low', 'Low']]);
    });
});
