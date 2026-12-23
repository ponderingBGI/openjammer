/**
 * A clip of sound's gain and fades on the core: the curves and the gain line's
 * law, the handles over the clip (a drag is one step of undo, the keys move
 * them), and a sound dropped on a track becoming a source and a clip of it.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Arrangement, ArrangementClip, AudioSource } from '../../../song/types';
import { dropSoundOnTrack, setSongTransportDriver, songTakesSounds, useArrangementStore, type SongTransportDriver } from '../../../store/arrangementStore';
import { useHistoryStore } from '../../../store/historyStore';
import { laneTrack, soundTrack } from '../../../song/beginSong';
import { ClipShapeView } from '../ClipShapeView';
import { dbToGain, draggedGain, fadeGain, fadeLabel, fadeLine, fadePath, FADE_SHAPES, gainHeight, gainLabel, nextShape } from '../clipShape';

const HEX = 'ab'.repeat(32);
const SOUND: AudioSource = { id: `src:audio:${HEX}`, kind: 'audio', name: 'Loop', assetId: HEX, frames: 48_000, sampleRate: 48_000, channels: 1, blob: `blob:${HEX}:loop.wav`, peaks: 'ff' };
const CLIP: ArrangementClip = { id: 'clip-1', sourceId: SOUND.id, startTick: 0, lengthTick: 1_920 };
const ARRANGEMENT: Arrangement = {
    name: 'Shapes', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], idCounter: 10,
    sources: { [SOUND.id]: SOUND },
    graph: { nodes: [], connections: [] },
    tracks: [{ id: 'track-1', ref: 'track-1', clips: [CLIP] }, { id: 'track-2', ref: 'track-2', clips: [] }],
};

const clipNow = () => useArrangementStore.getState().arrangement!.tracks[0]!.clips[0]!;

beforeAll(() => {
    class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
});

beforeEach(() => {
    useArrangementStore.getState().setArrangement(structuredClone(ARRANGEMENT));
    useHistoryStore.getState().clear();
    HTMLElement.prototype.setPointerCapture = vi.fn();
});

afterEach(() => {
    cleanup();
    useArrangementStore.getState().abortGesture();
    setSongTransportDriver(null);
});

describe('the curves and the gain line', () => {
    it('rise from silence to the full gain, as the engine plays them', () => {
        for (const shape of FADE_SHAPES) {
            expect(fadeGain(shape, 0)).toBe(0);
            expect(fadeGain(shape, 1)).toBeCloseTo(1, 6);
        }
        expect(fadeGain('linear', 0.5)).toBe(0.5);
        expect(fadeGain('constantPower', 0.5)).toBeCloseTo(Math.SQRT1_2, 6);
        expect(fadeGain('fast', 0.5)).toBe(0.75);
        expect(fadeGain('slow', 0.5)).toBe(0.25);
        expect(fadeGain('symmetric', 0.5)).toBeCloseTo(0.5, 6);
        expect(nextShape(undefined)).toBe('constantPower');
        expect(nextShape('symmetric')).toBe('linear');
    });

    it('stands unity five sixths up, and moves by decibels', () => {
        expect(gainHeight(undefined)).toBeCloseTo(60 / 72, 6);
        expect(gainHeight(4)).toBe(1);
        expect(gainHeight(0)).toBe(0);
        // The whole height is 72 dB: 7.2 px of a 72 px sound is 7.2 dB.
        expect(draggedGain(1, 7.2, 72)).toBeCloseTo(dbToGain(-7.2), 6);
        expect(draggedGain(1, -100, 72)).toBe(dbToGain(12));
        expect(draggedGain(1, 200, 72)).toBe(0);
        // Unity holds the line within half a dB; Shift moves a tenth as far.
        expect(draggedGain(1, 0.3, 72)).toBe(1);
        expect(draggedGain(1, 7.2, 72, true)).toBeCloseTo(dbToGain(-0.7), 6);
        expect(gainLabel(0.5)).toBe('-6.0 dB');
        expect(gainLabel(2)).toBe('+6.0 dB');
        expect(gainLabel(0)).toBe('-inf dB');
        expect(gainLabel(undefined)).toBe('0.0 dB');
    });

    it('draws what a fade takes away from the top down to its curve', () => {
        expect(fadePath('in', 'linear', 0, 100, 50)).toBe('');
        const path = fadePath('in', 'linear', 40, 100, 50, 18);
        expect(path.startsWith('M0,18 L0.00,68.00')).toBe(true);
        expect(path.endsWith('L40.00,18.00 L40.00,18 Z')).toBe(true);
        expect(fadePath('out', 'linear', 40, 100, 50).startsWith('M100,0 L100.00,50.00')).toBe(true);
        expect(fadeLine('in', 'linear', 40, 100, 50)).toMatch(/^M0\.00,50\.00 L.* L40\.00,0\.00$/);
        expect(fadeLabel('in', { lengthTick: 240, shape: 'symmetric' }, 960, 120)).toBe('Fade in 125 ms, S-curve');
        expect(fadeLabel('out', undefined, 960, 120)).toBe('Fade out: none');
    });
});

function shape(clip: ArrangementClip = clipNow(), selected = true) {
    return render(<ClipShapeView clip={clip} left={0} width={192} height={64} top={18} pxPerTick={0.1} ppq={960} bpm={120} selected={selected} name="Loop" />);
}

describe('the handles over a clip of sound', () => {
    it('drag a fade in along the clip, one step of undo', () => {
        shape();
        const handle = screen.getByRole('slider', { name: 'Fade in of Loop' });
        vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 292, top: 0, bottom: 64, width: 192, height: 64, x: 100, y: 0, toJSON: () => ({}) } as DOMRect);
        fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 100, clientY: 20 });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 124, clientY: 20 });
        expect(screen.getByRole('status')).toHaveTextContent('Fade in 125 ms, Linear');
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 148, clientY: 20 });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 148, clientY: 20 });
        expect(clipNow().fadeIn).toEqual({ lengthTick: 480 });
        expect(useHistoryStore.getState().cursor).toBe(1);
        act(() => useArrangementStore.getState().undo());
        expect(clipNow().fadeIn).toBeUndefined();
    });

    it('drag a fade out from the end, no longer than the clip, and Escape puts it back', () => {
        shape();
        const handle = screen.getByRole('slider', { name: 'Fade out of Loop' });
        vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 292, top: 0, bottom: 64, width: 192, height: 64, x: 100, y: 0, toJSON: () => ({}) } as DOMRect);
        fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 292, clientY: 20 });
        fireEvent.pointerMove(window, { pointerId: 2, clientX: 0, clientY: 20 });
        expect(clipNow().fadeOut).toEqual({ lengthTick: 1_920 });
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(clipNow().fadeOut).toBeUndefined();
        expect(useHistoryStore.getState().cursor).toBe(0);
    });

    it('stop a fade where the other one starts, so the grips never cross', () => {
        useArrangementStore.getState().apply({ kind: 'setClipFade', clipId: 'clip-1', edge: 'in', fade: { lengthTick: 480 } });
        shape();
        const handle = screen.getByRole('slider', { name: 'Fade out of Loop' });
        expect(handle.getAttribute('aria-valuemax')).toBe('1440');
        vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 292, top: 0, bottom: 64, width: 192, height: 64, x: 100, y: 0, toJSON: () => ({}) } as DOMRect);
        fireEvent.pointerDown(handle, { button: 0, pointerId: 3, clientX: 292, clientY: 20 });
        fireEvent.pointerMove(window, { pointerId: 3, clientX: 0, clientY: 20 });
        fireEvent.pointerUp(window, { pointerId: 3, clientX: 0, clientY: 20 });
        expect(clipNow().fadeOut).toEqual({ lengthTick: 1_440 });
        expect(clipNow().fadeIn).toEqual({ lengthTick: 480 });
    });

    it('drag the gain line down, and a double-click brings it back to unity', () => {
        shape();
        const line = screen.getByRole('slider', { name: 'Gain of Loop' });
        // The sound is 46 px tall: 72 dB over it.
        fireEvent.pointerDown(line, { button: 0, pointerId: 3, clientX: 50, clientY: 30 });
        fireEvent.pointerMove(window, { pointerId: 3, clientX: 50, clientY: 30 + 46 / 12 });
        fireEvent.pointerUp(window, { pointerId: 3, clientX: 50, clientY: 30 + 46 / 12 });
        expect(clipNow().gain).toBeCloseTo(dbToGain(-6), 6);
        cleanup();
        shape();
        fireEvent.doubleClick(screen.getByRole('slider', { name: 'Gain of Loop' }));
        expect(clipNow().gain).toBeUndefined();
        expect(useHistoryStore.getState().cursor).toBe(2);
    });

    it('move with the keys, and a double-click on a fade takes the next curve', () => {
        shape();
        fireEvent.keyDown(screen.getByRole('slider', { name: 'Gain of Loop' }), { key: 'ArrowDown' });
        expect(clipNow().gain).toBeCloseTo(dbToGain(-1), 6);
        fireEvent.keyDown(screen.getByRole('slider', { name: 'Fade in of Loop' }), { key: 'ArrowRight' });
        expect(clipNow().fadeIn).toEqual({ lengthTick: 60 });
        cleanup();
        shape();
        fireEvent.doubleClick(screen.getByRole('slider', { name: 'Fade in of Loop' }));
        expect(clipNow().fadeIn).toEqual({ lengthTick: 60, shape: 'constantPower' });
        fireEvent.keyDown(screen.getByRole('slider', { name: 'Fade out of Loop' }), { key: 'ArrowLeft' });
        expect(clipNow().fadeOut).toEqual({ lengthTick: 60 });
    });

    it('keep overlapping fades the song holds, and move them a step at a time', () => {
        // A clip of 1,920 ticks with two fades of 1,200: the song may hold them.
        useArrangementStore.getState().apply({ kind: 'setClipFades', clipId: 'clip-1', fadeIn: { lengthTick: 1_200 }, fadeOut: { lengthTick: 1_200 } });
        shape();
        const fadeIn = screen.getByRole('slider', { name: 'Fade in of Loop' });
        expect(fadeIn.getAttribute('aria-valuemax')).toBe('1200');
        fireEvent.keyDown(fadeIn, { key: 'ArrowLeft' });
        expect(clipNow().fadeIn).toEqual({ lengthTick: 1_140 });
        // It does not grow further into the other one.
        cleanup();
        shape();
        fireEvent.keyDown(screen.getByRole('slider', { name: 'Fade out of Loop' }), { key: 'ArrowLeft' });
        expect(clipNow().fadeOut).toEqual({ lengthTick: 1_200 });
    });

    it('leave a drag as it is when a second pointer presses a handle', () => {
        shape();
        const handle = screen.getByRole('slider', { name: 'Fade in of Loop' });
        vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 292, top: 0, bottom: 64, width: 192, height: 64, x: 100, y: 0, toJSON: () => ({}) } as DOMRect);
        fireEvent.pointerDown(handle, { button: 0, pointerId: 5, clientX: 100, clientY: 20 });
        fireEvent.pointerMove(window, { pointerId: 5, clientX: 148, clientY: 20 });
        // A second finger presses the gain line and lets go without moving.
        const line = screen.getByRole('slider', { name: 'Gain of Loop' });
        fireEvent.pointerDown(line, { button: 0, pointerId: 6, clientX: 50, clientY: 30 });
        fireEvent.pointerUp(window, { pointerId: 6, clientX: 50, clientY: 30 });
        expect(clipNow().fadeIn).toEqual({ lengthTick: 480 });
        fireEvent.pointerUp(window, { pointerId: 5, clientX: 148, clientY: 20 });
        expect(clipNow().fadeIn).toEqual({ lengthTick: 480 });
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('take Enter on a fade for its curve, and let nothing else have it', () => {
        useArrangementStore.getState().apply({ kind: 'setClipFade', clipId: 'clip-1', edge: 'in', fade: { lengthTick: 480 } });
        const outside = vi.fn();
        render(<div onKeyDown={outside}><ClipShapeView clip={clipNow()} left={0} width={192} height={64} top={18} pxPerTick={0.1} ppq={960} bpm={120} selected name="Loop" /></div>);
        const taken = !fireEvent.keyDown(screen.getByRole('slider', { name: 'Fade in of Loop' }), { key: 'Enter' });
        expect(taken).toBe(true);
        expect(outside).not.toHaveBeenCalled();
        expect(clipNow().fadeIn).toEqual({ lengthTick: 480, shape: 'constantPower' });
    });

    it('draw the fades always, and leave a locked clip as it is', () => {
        const { container } = shape({ ...CLIP, fadeIn: { lengthTick: 480 }, locked: true }, false);
        expect(container.querySelectorAll('.arrangement-clip-shape__cut')).toHaveLength(1);
        expect(container.querySelector('.arrangement-clip-shape')).toHaveClass('is-locked');
        fireEvent.keyDown(screen.getByRole('slider', { name: 'Gain of Loop' }), { key: 'ArrowUp' });
        fireEvent.pointerDown(screen.getByRole('slider', { name: 'Gain of Loop' }), { button: 0, pointerId: 4, clientX: 0, clientY: 0 });
        expect(clipNow().gain).toBeUndefined();
        expect(useHistoryStore.getState().cursor).toBe(0);
    });
});

describe('a sound dropped on a track', () => {
    const driver = (bring: SongTransportDriver['bringSound']): SongTransportDriver => ({ play: () => undefined, pause: () => undefined, seek: () => undefined, loop: () => undefined, lacks: () => '', bringSound: bring });

    it('becomes a source and a clip as long as the sound, one step of undo', async () => {
        expect(songTakesSounds()).toBe(false);
        const asked: unknown[] = [];
        const other: AudioSource = { ...SOUND, id: `src:audio:${'cd'.repeat(32)}`, assetId: 'cd'.repeat(32), name: 'Kick', frames: 24_000 };
        setSongTransportDriver(driver(async (what) => { asked.push(what); return other; }));
        expect(songTakesSounds()).toBe(true);
        const made = await dropSoundOnTrack('track-2', 960, { blob: `blob:${'cd'.repeat(32)}:kick.wav` });
        expect(asked).toEqual([{ blob: `blob:${'cd'.repeat(32)}:kick.wav` }]);
        // Half a second at 120 BPM is a beat: 960 ticks.
        expect(made).toEqual({ clipId: expect.any(String), trackId: 'track-2', endTick: 1_920 });
        const arr = useArrangementStore.getState().arrangement!;
        expect(arr.sources?.[other.id]).toEqual(other);
        expect(arr.tracks[1]!.clips).toEqual([{ id: (made as { clipId: string }).clipId, sourceId: other.id, startTick: 960, lengthTick: 960, name: 'Kick' }]);
        expect(useHistoryStore.getState().cursor).toBe(1);
        act(() => useArrangementStore.getState().undo());
        const back = useArrangementStore.getState().arrangement!;
        expect(back.tracks[1]!.clips).toEqual([]);
        expect(back.sources?.[other.id]).toBeUndefined();
    });

    it('adds only a clip for bytes the song has, and says why when it cannot', async () => {
        setSongTransportDriver(driver(async () => SOUND));
        await dropSoundOnTrack('track-2', 0, { blob: SOUND.blob! });
        const arr = useArrangementStore.getState().arrangement!;
        expect(Object.keys(arr.sources!)).toEqual([SOUND.id]);
        expect(arr.tracks[1]!.clips[0]).toMatchObject({ sourceId: SOUND.id, lengthTick: 1_920 });
        setSongTransportDriver(driver(async () => 'not a WAV file'));
        const file = new File([new Uint8Array(4)], 'noise.mp3');
        expect(await dropSoundOnTrack('track-2', 0, { file })).toBe('noise.mp3 could not go into the song: not a WAV file');
        setSongTransportDriver(null);
        expect(await dropSoundOnTrack('track-2', 0, { file })).toMatch(/on the core/);
    });

    it('says why when bringing a sound in fails outright, and the next one still comes in', async () => {
        setSongTransportDriver(driver(async () => { throw new Error('the file could not be read'); }));
        const file = new File([new Uint8Array(4)], 'broken.wav');
        expect(await dropSoundOnTrack('track-2', 0, { file })).toBe('broken.wav could not go into the song: the file could not be read');
        setSongTransportDriver(driver(async () => SOUND));
        expect(await dropSoundOnTrack('track-2', 0, { blob: SOUND.blob! })).toEqual({ clipId: expect.any(String), trackId: 'track-2', endTick: 1_920 });
    });

    it('begins the song on the lane there is, and gives one let go below a track of its own', async () => {
        setSongTransportDriver(driver(async () => SOUND));
        const { mintId } = useArrangementStore.getState();
        useArrangementStore.setState({ arrangement: null });
        const first = await dropSoundOnTrack(() => laneTrack(undefined, mintId), 0, { blob: SOUND.blob! });
        expect(first).toMatchObject({ trackId: 'track-1' });
        expect(useArrangementStore.getState().arrangement!.tracks.map((track) => track.clips.length)).toEqual([1]);

        const cursor = useHistoryStore.getState().cursor;
        const below = await dropSoundOnTrack((name) => soundTrack(name, mintId), 960, { blob: SOUND.blob! });
        const tracks = useArrangementStore.getState().arrangement!.tracks;
        expect(tracks[1]).toMatchObject({ id: (below as { trackId: string }).trackId, name: 'Loop', clips: [{ startTick: 960 }] });
        // The track and its clip are one step of undo.
        expect(useHistoryStore.getState().cursor).toBe(cursor + 1);
        act(() => useArrangementStore.getState().undo());
        expect(useArrangementStore.getState().arrangement!.tracks).toHaveLength(1);
    });

    it('begins no song for a sound that cannot come in', async () => {
        setSongTransportDriver(driver(async () => 'not a WAV file'));
        useArrangementStore.setState({ arrangement: null });
        await dropSoundOnTrack(() => laneTrack(undefined, useArrangementStore.getState().mintId), 0, { blob: SOUND.blob! });
        expect(useArrangementStore.getState().arrangement).toBeNull();
    });

    it('puts nothing in a song opened while the sound was brought in', async () => {
        let bring: (source: AudioSource) => void = () => undefined;
        setSongTransportDriver(driver(() => new Promise((resolve) => { bring = resolve; })));
        const dropped = dropSoundOnTrack('track-2', 0, { blob: SOUND.blob! });
        // Another song, with a track of the same name, opens before the sound is in.
        const other = structuredClone(ARRANGEMENT);
        other.name = 'Another';
        useArrangementStore.getState().setArrangement(other);
        bring(SOUND);
        expect(await dropped).toBeNull();
        expect(useArrangementStore.getState().arrangement!.tracks[1]!.clips).toEqual([]);
    });

    it('waits for a held drag to end, then brings in each of two drops of the same bytes', async () => {
        const other: AudioSource = { ...SOUND, id: `src:audio:${'cd'.repeat(32)}`, assetId: 'cd'.repeat(32), name: 'Kick', frames: 24_000 };
        setSongTransportDriver(driver(async () => other));
        const store = useArrangementStore.getState();
        store.beginGesture('Clip gain');
        store.previewGesture({ kind: 'setClipGain', clipId: 'clip-1', gain: 0.5 });
        const first = dropSoundOnTrack('track-2', 0, { blob: other.blob! });
        const second = dropSoundOnTrack('track-2', 960, { blob: other.blob! });
        await new Promise((resolve) => setTimeout(resolve, 120));
        // Nothing went in while the drag is held.
        expect(useArrangementStore.getState().arrangement!.tracks[1]!.clips).toEqual([]);
        useArrangementStore.getState().commitGesture();
        const made = [await first, await second];
        expect(made).toEqual([{ clipId: expect.any(String), trackId: 'track-2', endTick: 960 }, { clipId: expect.any(String), trackId: 'track-2', endTick: 1_920 }]);
        const arr = useArrangementStore.getState().arrangement!;
        expect(arr.tracks[1]!.clips.map((clip) => clip.id)).toEqual(made.map((item) => (item as { clipId: string }).clipId));
        expect(Object.keys(arr.sources!)).toEqual([SOUND.id, other.id]);
        expect(arr.tracks[0]!.clips[0]!.gain).toBe(0.5);
    });
});

describe('a lane on the core', () => {
    it('takes a library row dropped on it at the grid under the pointer, and a file after another', async () => {
        const { TrackLaneView } = await import('../TrackLaneView');
        const { useEditingContextStore } = await import('../../../store/editingContextStore');
        const { BLOB_DRAG_TYPE } = await import('../../../core/nodeKeys');
        vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
        // jsdom has no DragEvent: a mouse event carries where the drop is.
        vi.stubGlobal('DragEvent', class extends MouseEvent {});
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
        useEditingContextStore.setState({ snapMode: 'magnetic', gridUnit: 'beat' } as never);
        const brought: unknown[] = [];
        setSongTransportDriver({ play: () => undefined, pause: () => undefined, seek: () => undefined, loop: () => undefined, lacks: () => '', bringSound: async (what) => { brought.push(what); return SOUND; } });
        const arr = useArrangementStore.getState().arrangement!;
        const { container } = render(<TrackLaneView track={arr.tracks[1]!} arrangement={arr} pxPerTick={0.1} visibleStartTick={0} visibleEndTick={100_000} laneHeight={72} openHeight={300} index={1} />);
        const lane = container.querySelector<HTMLElement>('.arrangement-lane')!;
        vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue({ left: 10, right: 1010, top: 0, bottom: 72, width: 1000, height: 72, x: 10, y: 0, toJSON: () => ({}) } as DOMRect);
        const dataTransfer = { types: [BLOB_DRAG_TYPE], files: [], getData: (type: string) => (type === BLOB_DRAG_TYPE ? SOUND.blob : ''), dropEffect: 'none' };
        fireEvent.dragOver(lane, { dataTransfer, clientX: 110 });
        expect(container.querySelector('.arrangement-track')).toHaveClass('is-drop-target');
        // 100 px at a tenth of a pixel a tick is 1,000 ticks: the beat at 960.
        await act(async () => { fireEvent.drop(lane, { dataTransfer, clientX: 110 }); await new Promise((done) => setTimeout(done, 0)); });
        expect(brought).toEqual([{ blob: SOUND.blob }]);
        const clips = useArrangementStore.getState().arrangement!.tracks[1]!.clips;
        expect(clips).toEqual([expect.objectContaining({ sourceId: SOUND.id, startTick: 960, lengthTick: 1_920 })]);
        expect(useEditingContextStore.getState().viewports.arrangement.selection.clipIds).toEqual([clips[0]!.id]);
        expect(container.querySelector('.arrangement-track')).not.toHaveClass('is-drop-target');
        // Two files: one after the other.
        const files = [new File([new Uint8Array(4)], 'a.wav'), new File([new Uint8Array(4)], 'b.wav')];
        await act(async () => { fireEvent.drop(lane, { dataTransfer: { types: ['Files'], files, getData: () => '' }, clientX: 10 }); await new Promise((done) => setTimeout(done, 0)); });
        const after = useArrangementStore.getState().arrangement!.tracks[1]!.clips.map((clip) => clip.startTick).sort((a, b) => a - b);
        expect(after).toEqual([0, 960, 1_920]);
        expect(brought.slice(1)).toEqual([{ file: files[0] }, { file: files[1] }]);
    });
});
