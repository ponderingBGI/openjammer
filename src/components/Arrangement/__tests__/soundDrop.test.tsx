// @vitest-environment jsdom
/** Sounds held over the timeline and let go: where the ghosts lie, how the lanes part, and what comes of it. */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BLOB_DRAG_TYPE } from '../../../core/nodeKeys';
import type { Arrangement, AudioSource } from '../../../song/types';
import { setSongTransportDriver, useArrangementStore, type SoundDrop } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { ArrangementSurface } from '../ArrangementSurface';
import { midiBytes, track } from '../../../song/__tests__/midiBytes';
import { rulerHeight } from '../rulerHeight';

const HEX = 'ab'.repeat(32);
/** A second: two beats at 120 BPM. */
const SOUND: AudioSource = { id: `src:audio:${HEX}`, kind: 'audio', name: 'Loop', assetId: HEX, frames: 48_000, sampleRate: 48_000, channels: 1, blob: `blob:${HEX}:loop.wav` } as AudioSource;
const SONG: Arrangement = {
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: { [SOUND.id]: SOUND, notes: { id: 'notes', kind: 'midi', name: 'Notes', notes: [] } as never },
    tracks: [
        { id: 'keys', name: 'Keys', ref: 'piano', clips: [{ id: 'c1', sourceId: 'notes', startTick: 0, lengthTick: 960 }] },
        { id: 'loops', name: 'Loops', ref: 'loops', clips: [{ id: 'c2', sourceId: SOUND.id, startTick: 0, lengthTick: 1_920 }] },
        { id: 'bass', name: 'Bass', ref: 'voice', clips: [] },
    ],
};
const RULER = rulerHeight([]);
const LANE = 72;

let bring: (what: SoundDrop) => Promise<AudioSource | string>;
beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    // jsdom has no DragEvent: a mouse event carries where the hand is.
    vi.stubGlobal('DragEvent', class extends MouseEvent {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    bring = async () => SOUND;
    setSongTransportDriver({ play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop: vi.fn(), lacks: () => '', bringSound: (what) => bring(what) });
    useArrangementStore.getState().setArrangement(structuredClone(SONG));
    useEditingContextStore.setState({ snapMode: 'magnetic', gridUnit: 'beat' } as never);
    useEditingContextStore.getState().setViewport('arrangement', { pxPerTick: 0.1 });
});
afterEach(() => { cleanup(); setSongTransportDriver(null); });

/** Files as a drag carries them: only their kind and type until they are let go. */
const files = (...names: string[]) => {
    const all = names.map((name) => new File([new Uint8Array(4)], name, { type: name.endsWith('.wav') ? 'audio/wav' : name.endsWith('.png') ? 'image/png' : '' }));
    return { types: ['Files'], files: all, items: all.map(({ type }) => ({ kind: 'file', type })), getData: () => '', dropEffect: 'none' };
};

function hold() {
    const { container } = render(<ArrangementSurface active songNodeId="song" />);
    const field = container.querySelector<HTMLElement>('.arrangement-scroll')!;
    const header = useTrackLaneViewStore.getState().headerWidth;
    const at = (tick: number, lane: number) => ({ clientX: header + tick * 0.1, clientY: RULER + lane * LANE });
    return {
        container, field,
        over: (dataTransfer: unknown, tick: number, lane: number) => fireEvent.dragOver(field, { dataTransfer, ...at(tick, lane) }),
        drop: async (dataTransfer: unknown, tick: number, lane: number) => act(async () => { fireEvent.drop(field, { dataTransfer, ...at(tick, lane) }); await new Promise((done) => setTimeout(done, 0)); }),
        ghosts: () => [...container.querySelectorAll<HTMLElement>('.arrangement-sound-ghost')].map((ghost) => ghost.style.transform),
        gaps: () => [...container.querySelectorAll<HTMLElement>('.arrangement-track')].map((track) => Number.parseFloat(track.style.marginBottom) || 0),
    };
}
const tracks = () => useArrangementStore.getState().arrangement!.tracks;

describe('sounds held over the timeline', () => {
    it('part the lanes under an instrument, one for each, and lie at the beat', () => {
        const { over, ghosts, gaps, field } = hold();
        over(files('kick.wav', 'snare.wav'), 1_000, 0.5);
        expect(gaps()).toEqual([2 * LANE, 0, 0]);
        expect(ghosts()).toEqual([`translate(96px, ${LANE + 4}px)`, `translate(96px, ${2 * LANE + 4}px)`]);
        // The hand is in the room it made: nothing moves under it.
        over(files('kick.wav', 'snare.wav'), 1_000, 2.5);
        expect(gaps()).toEqual([2 * LANE, 0, 0]);
        fireEvent.dragLeave(field, { relatedTarget: document.body });
        expect(ghosts()).toEqual([]);
        expect(gaps()).toEqual([0, 0, 0]);
    });

    it('go on a track of sound itself, and under everything on the free ground', () => {
        const { over, ghosts, gaps, container } = hold();
        over(files('kick.wav'), 0, 1.5);
        expect(gaps()).toEqual([0, 0, 0]);
        expect(ghosts()).toEqual([`translate(0px, ${LANE + 4}px)`]);
        expect(container.querySelector('[data-track-id="loops"]')).toHaveClass('is-drop-target');
        over(files('kick.wav'), 0, 5);
        expect(ghosts()).toEqual([`translate(0px, ${3 * LANE + 4}px)`]);
    });

    it('leaves what is no sound to the rest of the app', () => {
        const { over, ghosts } = hold();
        // The browser asks for the default when nobody takes it.
        expect(over(files('photo.png'), 0, 0.5)).toBe(true);
        expect(ghosts()).toEqual([]);
        expect(over(files('photo.png', 'kick.wav'), 0, 0.5)).toBe(false);
    });
});

describe('sounds let go on the timeline', () => {
    it('get a track each where the lanes parted, chosen', async () => {
        const { drop, ghosts } = hold();
        await drop(files('kick.wav', 'snare.wav'), 1_000, 0.5);
        expect(tracks().map((track) => track.name)).toEqual(['Keys', 'Loop', 'Loop', 'Loops', 'Bass']);
        expect(tracks().slice(1, 3).map((track) => track.clips[0]!.startTick)).toEqual([960, 960]);
        expect(useEditingContextStore.getState().viewports.arrangement.selection.clipIds).toEqual(tracks().slice(1, 3).map((track) => track.clips[0]!.id));
        expect(ghosts()).toEqual([]);
    });

    it('stay as ghosts under their names until they are in, in the room that was made', async () => {
        let come: (source: AudioSource) => void = () => undefined;
        bring = () => new Promise((resolve) => { come = resolve; });
        const { drop, gaps, container } = hold();
        await drop(files('kick.wav'), 0, 0.5);
        expect(container.querySelector('.arrangement-sound-ghost')).toHaveTextContent('kick');
        expect(gaps()).toEqual([LANE, 0, 0]);
        await act(async () => { come(SOUND); await new Promise((done) => setTimeout(done, 0)); });
        expect(container.querySelector('.arrangement-sound-ghost')).toBeNull();
        expect(gaps()).toEqual([0, 0, 0, 0]);
    });

    it('takes a row of the library, onto a track of sound', async () => {
        const asked: SoundDrop[] = [];
        bring = async (what) => { asked.push(what); return SOUND; };
        const { drop } = hold();
        await drop({ types: [BLOB_DRAG_TYPE], files: [], getData: (type: string) => (type === BLOB_DRAG_TYPE ? SOUND.blob : '') }, 1_920, 1.5);
        expect(asked).toEqual([{ blob: SOUND.blob }]);
        expect(tracks()[1]!.clips.map((clip) => clip.startTick)).toEqual([0, 1_920]);
    });

    it('says why one could not come in', async () => {
        bring = async () => 'not a sound';
        const { drop } = hold();
        await drop(files('kick.wav'), 0, 0.5);
        expect(useArrangementStore.getState().transportError).toBe('kick.wav could not go into the song: not a sound');
        expect(tracks()).toHaveLength(3);
    });
});

describe('a MIDI file', () => {
    const note = (channel: number, pitch: number) => track([0, 0x90 | channel, pitch, 100], [96, 0x80 | channel, pitch, 0]);
    const midi = (...parts: number[][]) => {
        const file = new File([midiBytes(parts) as BlobPart], 'Tune.mid', { type: 'audio/midi' });
        return { types: ['Files'], files: [file], items: [{ kind: 'file', type: file.type }], getData: () => '', dropEffect: 'none' };
    };

    it('goes on the instrument it is held over, and under a track of sound', () => {
        const { over, ghosts, gaps } = hold();
        over(midi(), 1_000, 0.5);
        expect(gaps()).toEqual([0, 0, 0]);
        expect(ghosts()).toEqual(['translate(96px, 4px)']);
        over(midi(), 1_000, 1.5);
        expect(gaps()).toEqual([0, LANE, 0]);
    });

    it('begins on a bar line, unless another grid was chosen', () => {
        useEditingContextStore.setState({ gridUnit: 'adaptive' });
        const { over, ghosts } = hold();
        over(midi(), 5_000, 0.5);
        expect(ghosts()).toEqual(['translate(384px, 4px)']);
    });

    it('is played by that instrument when it has one part, and gets a track for each of more', async () => {
        const { drop } = hold();
        const landed = () => vi.waitFor(() => expect(useEditingContextStore.getState().viewports.arrangement.selection.clipIds.length).toBeGreaterThan(0));
        await drop(midi(note(0, 60)), 1_920, 0.5);
        await landed();
        expect(tracks().map((track) => track.name)).toEqual(['Keys', 'Loops', 'Bass']);
        expect(tracks()[0]!.clips.map((clip) => clip.startTick)).toEqual([0, 1_920]);
        useEditingContextStore.getState().setSelection('arrangement', { clipIds: [] });
        await drop(midi(note(0, 60), note(9, 38)), 0, 0.5);
        await landed();
        expect(tracks()).toHaveLength(5);
        expect(tracks().filter((track) => track.voice)).toHaveLength(2);
        expect(useArrangementStore.getState().transportError ?? null).toBeNull();
    });
});
