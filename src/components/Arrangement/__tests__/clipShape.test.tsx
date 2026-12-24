/**
 * A clip of sound's gain and fades on the core: the curves and the gain line's
 * law, the handles over the clip (a drag is one step of undo, the keys move
 * them), and a sound dropped on a track becoming a source and a clip of it.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Arrangement, ArrangementClip, AudioSource, MidiSource } from '../../../song/types';
import { useCoreLive } from '../../../core/coreLiveStore';
import { useCoreRelink } from '../../Dialogs/coreRelinkStore';
import { followsTempo, toggleFollowsTempo } from '../../../song/editingActions';
import { dropSounds, setSongTransportDriver, songTakesSounds, useArrangementStore, type SongTransportDriver } from '../../../store/arrangementStore';
import { useHistoryStore } from '../../../store/historyStore';
import { newTracks } from '../../../song/beginSong';
import { timebase } from '../../../song/time';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { ClipShapeView } from '../ClipShapeView';
import { ClipView } from '../ClipView';
import { dbToGain, fadeGain, fadeLabel, fadeLine, fadePath, FADE_SHAPES, gainAt, gainHeight, gainLabel, levelPath, nextShape } from '../clipShape';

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

    it('stands a little above the middle at 0 dB, and goes with the hand', () => {
        expect(gainHeight(undefined)).toBeCloseTo(0.63, 2);
        expect(gainHeight(4)).toBe(1);
        expect(gainHeight(0)).toBe(0);
        // Where a line of some gain stands is that gain again.
        for (const db of [-40, -12, -6, 6]) expect(gainAt(gainHeight(dbToGain(db)), 60)).toBeCloseTo(dbToGain(db), 6);
        expect(gainAt(1.4, 60)).toBe(dbToGain(12));
        expect(gainAt(-0.2, 60)).toBe(0);
        // 0 dB holds a hand that is within three pixels, but not one that is careful.
        expect(gainAt(gainHeight(1) - 2 / 60, 60)).toBe(1);
        expect(gainAt(gainHeight(1) - 2 / 60, 60, true)).toBeLessThan(1);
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
    return render(<ClipShapeView fades levelled clip={clip} left={0} y={4} width={192} height={64} top={18} pxPerTick={0.1} ppq={960} bpm={120} selected={selected} name="Loop" />);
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
        // A second finger presses the other handle and lets go without moving.
        const line = screen.getByRole('slider', { name: 'Fade out of Loop' });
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
        render(<div onKeyDown={outside}><ClipShapeView fades levelled clip={clipNow()} left={0} y={4} width={192} height={64} top={18} pxPerTick={0.1} ppq={960} bpm={120} selected name="Loop" /></div>);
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
        expect(clipNow().gain).toBeUndefined();
        expect(useHistoryStore.getState().cursor).toBe(0);
    });
});

describe('the line across a clip', () => {
    const NOTES: MidiSource = { id: 'src:midi:m', kind: 'midi', name: 'Notes', notes: [{ id: 'n', tick: 0, durTick: 240, pitch: 60 }], lengthTick: 1_920 };
    const song: Arrangement = { ...ARRANGEMENT, sources: { ...ARRANGEMENT.sources, [NOTES.id]: NOTES }, tracks: [ARRANGEMENT.tracks[0]!, { id: 'track-2', ref: 'track-2', clips: [{ id: 'clip-2', sourceId: NOTES.id, startTick: 0, lengthTick: 1_920 }] }] };
    /** The clip as the timeline shows it now: 64 px, no name. */
    const show = (track: number) => {
        const { arrangement } = useArrangementStore.getState();
        const { id, clips: [clip] } = arrangement!.tracks[track]!;
        const { container } = render(<ClipView clip={clip!} source={arrangement!.sources![clip!.sourceId]!} trackName="Loop" range={{ lo: 50, hi: 70 }} pxPerTick={0.1} laneHeight={72} selected={false} onSelect={() => undefined} trackId={id!} onEnter={enter} above={4} timebase={timebase(arrangement!)} sight={{ left: 0, width: 500 }} until={Infinity} />);
        return container.querySelector<HTMLElement>('.arrangement-clip__level')!;
    };
    const enter = vi.fn();
    const gainOf = (track: number) => useArrangementStore.getState().arrangement!.tracks[track]!.clips[0]!.gain;
    const pull = async (line: HTMLElement, dx: number, dy: number) => {
        fireEvent.pointerDown(line, { button: 0, pointerId: 1, clientX: 60, clientY: 30 });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 60 + dx, clientY: 30 + dy });
        await act(async () => { fireEvent.pointerUp(window, { pointerId: 1, clientX: 60 + dx, clientY: 30 + dy }); });
    };
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(structuredClone(song));
        useEditingContextStore.getState().setSelection('arrangement', { clipIds: [] });
        document.elementFromPoint = () => null;
        enter.mockClear();
    });

    it('is pulled down on a clip of notes as on one of sound, one step of undo', async () => {
        for (const track of [0, 1]) {
            await pull(show(track), 1, 64 * (gainHeight(1) - gainHeight(0.5)));
            expect(gainOf(track)).toBeCloseTo(0.5, 2);
            cleanup();
        }
        expect(useHistoryStore.getState().cursor).toBe(2);
        // A double click on it goes back to 0 dB, and at 0 dB into the clip.
        // A real press leaves the pointer with the clip, so the double click is the clip's, not the line's.
        const twice = (level: Element) => { fireEvent.pointerDown(level); fireEvent.pointerUp(level); fireEvent.doubleClick(level.closest('.arrangement-clip')!); };
        twice(show(1));
        expect(gainOf(1)).toBeUndefined();
        expect(enter).not.toHaveBeenCalled();
        cleanup();
        twice(show(1));
        expect(enter).toHaveBeenCalled();
    });

    it('takes the other chosen clips along, each at its own distance', async () => {
        useArrangementStore.getState().apply({ kind: 'setClipGain', clipId: 'clip-1', gain: dbToGain(-6) });
        useEditingContextStore.getState().setSelection('arrangement', { clipIds: ['clip-1', 'clip-2'] });
        await pull(show(1), 0, 64 * (gainHeight(1) - gainHeight(dbToGain(-6))));
        expect(gainLabel(gainOf(1))).toBe('-6.0 dB');
        expect(gainLabel(gainOf(0))).toBe('-12.0 dB');
        cleanup();
        await pull(show(1), 0, 200);
        expect([gainOf(0), gainOf(1)]).toEqual([0, 0]);
    });

    it('moves the clip when it is pulled sideways', async () => {
        await pull(show(1), 96, 3);
        expect(gainOf(1)).toBeUndefined();
        expect(useArrangementStore.getState().arrangement!.tracks[1]!.clips[0]!.startTick).toBe(960);
    });
});

describe('a sound dropped on a track', () => {
    const driver = (bring: SongTransportDriver['bringSound']): SongTransportDriver => ({ play: () => undefined, pause: () => undefined, seek: () => undefined, loop: () => undefined, lacks: () => '', bringSound: bring });

    it('becomes a source and a clip as long as the sound, one step of undo', async () => {
        expect(songTakesSounds()).toBe(false);
        const asked: unknown[] = [];
        const other: AudioSource = { ...SOUND, id: `src:audio:${'cd'.repeat(32)}`, assetId: 'cd'.repeat(32), name: 'Kick', frames: 24_000, blob: `blob:${'cd'.repeat(32)}:kick.wav` };
        setSongTransportDriver(driver(async (what) => { asked.push(what); return other; }));
        expect(songTakesSounds()).toBe(true);
        const { clipIds } = await dropSounds('track-2', 960, [{ blob: `blob:${'cd'.repeat(32)}:kick.wav` }]);
        expect(asked).toEqual([{ blob: `blob:${'cd'.repeat(32)}:kick.wav` }]);
        // Half a second at 120 BPM is a beat: 960 ticks.
        const arr = useArrangementStore.getState().arrangement!;
        expect(arr.sources?.[other.id]).toEqual(other);
        expect(arr.tracks[1]!.clips).toEqual([{ id: clipIds[0], sourceId: other.id, startTick: 960, lengthTick: 960 }]);
        expect(useHistoryStore.getState().cursor).toBe(1);
        act(() => useArrangementStore.getState().undo());
        const back = useArrangementStore.getState().arrangement!;
        expect(back.tracks[1]!.clips).toEqual([]);
        expect(back.sources?.[other.id]).toBeUndefined();
    });

    it('adds only a clip for bytes the song has, and says why when it cannot', async () => {
        setSongTransportDriver(driver(async () => SOUND));
        await dropSounds('track-2', 0, [{ blob: SOUND.blob! }]);
        const arr = useArrangementStore.getState().arrangement!;
        expect(Object.keys(arr.sources!)).toEqual([SOUND.id]);
        expect(arr.tracks[1]!.clips[0]).toMatchObject({ sourceId: SOUND.id, lengthTick: 1_920 });
        setSongTransportDriver(driver(async () => 'not a WAV file'));
        const file = new File([new Uint8Array(4)], 'noise.mp3');
        expect(await dropSounds('track-2', 0, [{ file }])).toEqual({ clipIds: [], problems: ['noise.mp3 could not go into the song: not a WAV file'] });
        setSongTransportDriver(null);
        expect((await dropSounds('track-2', 0, [{ file }])).problems[0]).toMatch(/on the core/);
    });

    it('says why when bringing a sound in fails outright, and the next one still comes in', async () => {
        setSongTransportDriver(driver(async () => { throw new Error('the file could not be read'); }));
        const file = new File([new Uint8Array(4)], 'broken.wav');
        expect(await dropSounds('track-2', 0, [{ file }])).toEqual({ clipIds: [], problems: ['broken.wav could not go into the song: the file could not be read'] });
        setSongTransportDriver(driver(async () => SOUND));
        expect(await dropSounds('track-2', 0, [{ blob: SOUND.blob! }])).toEqual({ clipIds: [expect.any(String)], problems: [] });
    });

    it('gives sounds let go beside the tracks one each, under the track they were held over, all of it one step of undo', async () => {
        const other: AudioSource = { ...SOUND, id: `src:audio:${'cd'.repeat(32)}`, assetId: 'cd'.repeat(32), name: 'Kick', frames: 24_000, blob: `blob:${'cd'.repeat(32)}:kick.wav` };
        setSongTransportDriver(driver(async (what) => ('blob' in what && what.blob === other.blob ? other : SOUND)));
        const { mintId } = useArrangementStore.getState();
        const { clipIds } = await dropSounds((names) => newTracks(names, mintId, { under: 'track-1' }), 960, [{ blob: SOUND.blob! }, { blob: other.blob! }]);
        const now = () => useArrangementStore.getState().arrangement!.tracks;
        expect(now().map((track) => track.name)).toEqual([ARRANGEMENT.tracks[0]!.name, 'Loop', 'Kick', ARRANGEMENT.tracks[1]!.name]);
        // Stems begin together.
        expect(now().slice(1, 3).map((track) => track.clips)).toEqual([[expect.objectContaining({ id: clipIds[0], startTick: 960 })], [expect.objectContaining({ id: clipIds[1], startTick: 960 })]]);
        expect(useHistoryStore.getState().cursor).toBe(1);
        act(() => useArrangementStore.getState().undo());
        expect(now()).toHaveLength(2);
    });

    it('puts several on one track one after the other', async () => {
        setSongTransportDriver(driver(async () => SOUND));
        await dropSounds('track-2', 960, [{ blob: SOUND.blob! }, { blob: SOUND.blob! }]);
        expect(useArrangementStore.getState().arrangement!.tracks[1]!.clips.map((clip) => clip.startTick)).toEqual([960, 2_880]);
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('begins the song with the sound where nothing else plays, on no empty track', async () => {
        setSongTransportDriver(driver(async () => SOUND));
        useArrangementStore.setState({ arrangement: null });
        await dropSounds((names) => newTracks(names, useArrangementStore.getState().mintId), 0, [{ blob: SOUND.blob! }, { blob: SOUND.blob! }]);
        expect(useArrangementStore.getState().arrangement!.tracks.map((track) => [track.name, track.clips.length])).toEqual([['Loop', 1], ['Loop', 1]]);
    });

    describe('that is a loop', () => {
        // Two bars at 96 last five seconds.
        const LOOP: AudioSource = { ...SOUND, id: `src:audio:${'ef'.repeat(32)}`, assetId: 'ef'.repeat(32), name: 'Dusty', frames: 240_000, blob: `blob:${'ef'.repeat(32)}:dusty.wav` };
        const loops = { ...driver(async (what) => ('blob' in what && what.blob === LOOP.blob ? LOOP : SOUND)), soundBpm: async (source: AudioSource) => (source.id === LOOP.id ? 96 : 0) };

        it('lands on its bars and follows the tempo of the song', async () => {
            setSongTransportDriver(loops);
            await dropSounds('track-2', 960, [{ blob: LOOP.blob! }]);
            const arr = useArrangementStore.getState().arrangement!;
            expect(arr.tempoBpm).toBe(120);
            expect(arr.sources?.[LOOP.id]).toEqual({ ...LOOP, naturalBpm: 96 });
            expect(arr.tracks[1]!.clips[0]).toMatchObject({ startTick: 960, lengthTick: 8 * 960 });
        });

        it('gives its tempo to a song with nothing in it, and one undo takes both back', async () => {
            setSongTransportDriver(loops);
            const empty = { ...ARRANGEMENT, sources: undefined, tracks: ARRANGEMENT.tracks.map((track) => ({ ...track, clips: [] })) };
            act(() => useArrangementStore.getState().setArrangement(empty, { history: 'keep' }));
            await dropSounds('track-2', 0, [{ blob: LOOP.blob! }, { blob: SOUND.blob! }]);
            const arr = () => useArrangementStore.getState().arrangement!;
            expect(arr().tempoBpm).toBe(96);
            // The sound after it lasts a second: 1.6 beats at the new tempo.
            expect(arr().tracks[1]!.clips.map((clip) => [clip.startTick, clip.lengthTick])).toEqual([[0, 7_680], [7_680, 1_536]]);
            act(() => useArrangementStore.getState().undo());
            expect(arr().tempoBpm).toBe(120);
            expect(arr().tracks[1]!.clips).toEqual([]);
        });

        it('is as it was played when it was played here', async () => {
            setSongTransportDriver(loops);
            await dropSounds('track-2', 0, [{ blob: LOOP.blob!, lead: 0 } as never]);
            expect(useArrangementStore.getState().arrangement!.sources?.[LOOP.id]).toEqual(LOOP);
        });
    });

    it('follows the tempo from now on when it is told to, and goes at its own speed again', async () => {
        setSongTransportDriver(driver(async () => SOUND));
        const { clipIds } = await dropSounds('track-2', 0, [{ blob: SOUND.blob! }]);
        const bpm = () => (useArrangementStore.getState().arrangement!.sources?.[SOUND.id] as AudioSource).naturalBpm;
        useEditingContextStore.getState().setSelection('arrangement', { clipIds });
        expect(followsTempo()).toBe(false);
        await toggleFollowsTempo();
        expect(bpm()).toBe(120);
        expect(followsTempo()).toBe(true);
        await toggleFollowsTempo();
        expect(bpm()).toBeUndefined();
        act(() => useArrangementStore.getState().undo());
        expect(bpm()).toBe(120);
    });

    it('brings in the ones it can, and says which it could not', async () => {
        setSongTransportDriver(driver(async (what) => ('file' in what ? 'not a WAV file' : SOUND)));
        const { clipIds, problems } = await dropSounds('track-2', 0, [{ file: new File([], 'noise.wav') }, { blob: SOUND.blob! }]);
        expect(clipIds).toHaveLength(1);
        expect(problems).toEqual(['noise.wav could not go into the song: not a WAV file']);
    });

    it('begins no song for a sound that cannot come in', async () => {
        setSongTransportDriver(driver(async () => 'not a WAV file'));
        useArrangementStore.setState({ arrangement: null });
        await dropSounds((names) => newTracks(names, useArrangementStore.getState().mintId), 0, [{ blob: SOUND.blob! }]);
        expect(useArrangementStore.getState().arrangement).toBeNull();
    });

    it('puts nothing in a song opened while the sound was brought in', async () => {
        let bring: (source: AudioSource) => void = () => undefined;
        setSongTransportDriver(driver(() => new Promise((resolve) => { bring = resolve; })));
        const dropped = dropSounds('track-2', 0, [{ blob: SOUND.blob! }]);
        // Another song, with a track of the same name, opens before the sound is in.
        const other = structuredClone(ARRANGEMENT);
        other.name = 'Another';
        useArrangementStore.getState().setArrangement(other);
        bring(SOUND);
        expect(await dropped).toEqual({ clipIds: [], problems: [] });
        expect(useArrangementStore.getState().arrangement!.tracks[1]!.clips).toEqual([]);
    });

    it('waits for a held drag to end, then brings in each of two drops of the same bytes', async () => {
        const other: AudioSource = { ...SOUND, id: `src:audio:${'cd'.repeat(32)}`, assetId: 'cd'.repeat(32), name: 'Kick', frames: 24_000 };
        setSongTransportDriver(driver(async () => other));
        const store = useArrangementStore.getState();
        store.beginGesture('Clip gain');
        store.previewGesture({ kind: 'setClipGain', clipId: 'clip-1', gain: 0.5 });
        const first = dropSounds('track-2', 0, [{ blob: other.blob! }]);
        const second = dropSounds('track-2', 960, [{ blob: other.blob! }]);
        await new Promise((resolve) => setTimeout(resolve, 120));
        // Nothing went in while the drag is held.
        expect(useArrangementStore.getState().arrangement!.tracks[1]!.clips).toEqual([]);
        useArrangementStore.getState().commitGesture();
        const made = [...(await first).clipIds, ...(await second).clipIds];
        const arr = useArrangementStore.getState().arrangement!;
        expect(arr.tracks[1]!.clips.map((clip) => clip.id)).toEqual(made);
        expect(Object.keys(arr.sources!)).toEqual([SOUND.id, other.id]);
        expect(arr.tracks[0]!.clips[0]!.gain).toBe(0.5);
    });
});

describe('the points on the line of a clip\'s gain', () => {
    const bent = (...points: Array<[number, number]>) => ({ ...clipNow(), envelope: points.map(([tick, gain]) => ({ tick, gain })) });
    const bend = (clip: ArrangementClip) => {
        useArrangementStore.getState().apply({ kind: 'setClipEnvelope', clipId: 'clip-1', envelope: clip.envelope });
        shape(clipNow());
        return screen.getAllByRole('slider', { name: /^Point/ });
    };
    const pull = (handle: HTMLElement, x: number, y: number) => {
        fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 100, clientY: 40 });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 100 + x, clientY: 40 + y });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 100 + x, clientY: 40 + y });
    };

    it('draws straight from point to point, where each is heard', () => {
        expect(levelPath(bent([480, 1], [960, 0]), 100, 0.1)).toBe('M0.00,36.90 L48.00,36.90 L96.00,100.00 L192.00,100.00');
    });

    it('goes up and down with the hand and stays on its beat, or along and no further than the next', () => {
        const [first] = bend(bent([480, 1], [960, 1]));
        pull(first!, 3, 46);
        expect(clipNow().envelope).toEqual([{ tick: 480, gain: 0 }, { tick: 960, gain: 1 }]);
        act(() => { useHistoryStore.getState().undo(); });
        expect(clipNow().envelope).toEqual([{ tick: 480, gain: 1 }, { tick: 960, gain: 1 }]);
        pull(first!, 90, 1);
        expect(clipNow().envelope).toEqual([{ tick: 960, gain: 1 }, { tick: 960, gain: 1 }]);
    });

    it('goes with a double-click or Delete, and the clip stays', () => {
        const outside = vi.fn();
        window.addEventListener('keydown', outside);
        const [first, second] = bend(bent([480, 0.5], [960, 1]));
        fireEvent.keyDown(second!, { key: 'Delete' });
        window.removeEventListener('keydown', outside);
        expect(outside).not.toHaveBeenCalled();
        expect(clipNow().envelope).toEqual([{ tick: 480, gain: 0.5 }]);
        cleanup();
        fireEvent.doubleClick(bend(clipNow())[0]!);
        expect(first).toBeDefined();
        expect(clipNow()).not.toHaveProperty('envelope');
    });

    it('says where it lies that its file is missing, and a press there goes to find it', () => {
        useCoreLive.setState({ missing: new Map() });
        const arrangement = useArrangementStore.getState().arrangement!;
        render(<ClipView clip={CLIP} source={SOUND} trackName="Loop" range={{ lo: 50, hi: 70 }} pxPerTick={0.1} laneHeight={72} selected={false} onSelect={() => undefined} trackId="track-1" above={4} timebase={timebase(arrangement)} sight={{ left: 0, width: 500 }} until={Infinity} />);
        expect(screen.queryByRole('button', { name: /^Find/ })).toBeNull();
        act(() => useCoreLive.setState({ missing: new Map([[HEX, { hash: HEX, name: 'loop.wav', readers: [] }]]) }));
        expect(document.querySelector('.arrangement-clip')!.classList).toContain('is-lost');
        fireEvent.click(screen.getByRole('button', { name: /^Find/ }));
        expect(useCoreRelink.getState().open).toBe(true);
        useCoreRelink.getState().close();
        // Found: it is a clip like any other.
        act(() => useCoreLive.setState({ missing: new Map() }));
        expect(document.querySelector('.is-lost')).toBeNull();
    });
});
