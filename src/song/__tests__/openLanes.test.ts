import { afterEach, describe, expect, it } from 'vitest';
import { emptyOverlay, projectGraph } from '../../core/projection';
import { docFromLines, emptyDoc, type Kind } from '../../core/protocol';
import shipped from '../../core/__tests__/fixtures/kinds';
import { useArrangementStore } from '../../store/arrangementStore';
import { instruments, laneWithoutTrack, openLanes, playerOf } from '../beginSong';
import { emptySong } from '../emptySong';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const lanes = (...patch: string[]) => openLanes(projectGraph({ kinds: KINDS, patch: docFromLines(patch), layout: emptyDoc() }, emptyOverlay())).map(({ instrument, name }) => [instrument, name]);

describe('the lane of an instrument that has no track yet', () => {
    it('is called what the instrument is called', () => {
        expect(lanes('node keys keys.in', 'node bass audio.voice', 'wire keys.notes -> bass.notes')).toEqual([['bass', 'Bass']]);
    });

    it('is one for each hand of a split keyboard, called after what sounds there', () => {
        expect(lanes(
            'node keys keys.in', 'node low note.range high=59', 'node high note.range low=60', 'node bass audio.voice', 'node bell audio.voice',
            'wire keys.notes -> low.notes', 'wire keys.notes -> high.notes', 'wire low.notes -> bass.notes', 'wire high.notes -> bell.notes',
        )).toEqual([['bass', 'Bass'], ['bell', 'Bell']]);
        expect(lanes('node keys keys.in', 'node low note.range', 'wire keys.notes -> low.notes')).toEqual([['low', 'Low']]);
    });
});

describe('two instruments under the same keys', () => {
    const both = ['node keys keys.in', 'node bass audio.voice', 'node bell audio.voice', 'wire keys.notes -> bass.notes', 'wire keys.notes -> bell.notes'];
    afterEach(() => useArrangementStore.setState({ arrangement: null }));

    it('have one lane while neither has a track', () => {
        expect(lanes(...both)).toEqual([['bass', 'Bass + Bell']]);
    });

    it('have one each from when the song has a track for the first, before the engine has wired the keys through it', () => {
        useArrangementStore.setState({ arrangement: emptySong('Bass', 'bass') });
        expect(lanes(...both)).toEqual([['bass', 'Bass'], ['bell', 'Bell']]);
    });
});

describe('the lane of an instrument that is hit by hand', () => {
    const graph = (...patch: string[]) => projectGraph({ kinds: KINDS, patch: docFromLines(patch), layout: emptyDoc() }, emptyOverlay());

    it('is that of the keyboard that plays it', () => {
        const played = graph('node keys keys.in', 'node kit audio.drums', 'wire keys.notes -> kit.notes');
        expect(playerOf('kit', played)).toBe('keys');
        expect(laneWithoutTrack('kit', played)).toMatchObject({ keys: 'keys', instrument: 'kit' });
    });

    it('is its own under a keyboard that plays another instrument too: the hand hits only the kit', () => {
        const both = graph('node keys keys.in', 'node bass audio.voice', 'node kit audio.drums', 'wire keys.notes -> bass.notes', 'wire keys.notes -> kit.notes');
        expect(playerOf('kit', both)).toBe('kit');
        expect(laneWithoutTrack('kit', both)).toEqual({ instrument: 'kit', also: [], name: 'Kit' });
    });

    it('is its own when nothing else plays it', () => {
        const alone = graph('node keys keys.in', 'node bass audio.voice', 'wire keys.notes -> bass.notes', 'node kit audio.drums');
        expect(playerOf('kit', alone)).toBe('kit');
        expect(laneWithoutTrack('kit', alone)).toEqual({ instrument: 'kit', also: [], name: 'Kit' });
        expect(laneWithoutTrack('gone', alone)).toBeUndefined();
    });
});

describe('the instruments that have a lane', () => {
    const those = (...patch: string[]) => instruments(projectGraph({ kinds: KINDS, patch: docFromLines(patch), layout: emptyDoc() }, emptyOverlay()));

    it('are all that make sound of notes, whether a keyboard plays them or nothing does', () => {
        expect(those(
            'node keys keys.in', 'node bass audio.voice', 'wire keys.notes -> bass.notes', 'node kit audio.drums',
            'node room audio.reverb', 'wire bass.audio -> room.audio', 'node mic audio.in',
        )).toEqual(['bass', 'kit']);
    });

    it('are not those a card plays', () => {
        expect(those('node steps note.steps', 'node kit audio.drums', 'wire steps.notes -> kit.notes')).toEqual([]);
    });
});
