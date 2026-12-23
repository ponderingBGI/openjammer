import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSongTransportDriver, useArrangementStore, type SongTransportDriver } from '../arrangementStore';
import { buildTempoMap, tickToSample } from '../../song/tempoMap';
import { useHistoryStore } from '../historyStore';
import type { TransportFrame } from '../../song/transportFrame';
import type { Arrangement } from '../../song/types';

const logWarn = vi.hoisted(() => vi.fn());

vi.mock('../../utils/log', () => ({ logger: () => ({ warn: logWarn, error: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));

const seed: Arrangement = {
    name: 'store',
    tempoBpm: 120,
    ppq: 960,
    graph: {
        nodes: [
            { ref: 'keys', type: 'keys' },
            { ref: 'spk', type: 'speaker' },
        ],
        connections: [{ from: 'keys', to: 'spk' }],
    },
    sources: { midi: { id: 'midi', kind: 'midi', name: 'MIDI', lengthTick: 3840, notes: [{ tick: 0, durTick: 480, pitch: 60 }] } },
    tracks: [
        { ref: 'keys', name: 'Keys', clips: [{ sourceId: 'midi', startTick: 0, lengthTick: 3840 }] },
    ],
};

const store = () => useArrangementStore.getState();

/** A song transport that plays nothing and says what it was asked. */
const driver = () => ({
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    loop: vi.fn(),
    lacks: vi.fn(() => 'lacks'),
    arm: vi.fn(() => null),
    record: vi.fn(),
    stopRecording: vi.fn(),
    click: vi.fn(),
    countIn: vi.fn(),
});

/** The engine says where its transport is: the frame the driver's owner hands the store. */
const engine = (frame: TransportFrame) => store().receiveTransportFrame(frame);

describe('arrangementStore — the timeline SSOT + command-log', () => {
    // The song's transport is the core's: the store asks it, its frames answer.
    let core: ReturnType<typeof driver>;

    beforeEach(() => {
        vi.clearAllMocks();
        core = driver();
        setSongTransportDriver(core as unknown as SongTransportDriver);
        store().setArrangement(seed);
    });
    afterEach(() => {
        store().stop();
        setSongTransportDriver(null);
        vi.useRealTimers();
    });

    it('normalizes on load (every entity has an id)', () => {
        const arr = store().arrangement!;
        expect(arr.tracks[0]!.id).toBeTruthy();
        expect(arr.tracks[0]!.clips[0]!.id).toBeTruthy();
        const source = arr.sources!.midi!;
        expect(source.kind === 'midi' && source.notes[0]!.id).toBeTruthy();
    });

    it('apply → undo → redo restores exactly (one shared history)', () => {
        const before = store().arrangement!;
        const trackId = before.tracks[0]!.id!;
        store().apply({ kind: 'setTrackMute', trackId, mute: true });
        expect(store().arrangement!.tracks[0]!.mute).toBe(true);

        store().undo();
        expect(store().arrangement).toEqual(before); // byte-exact restore
        expect(store().arrangement!.tracks[0]!.mute).toBeUndefined();

        store().redo();
        expect(store().arrangement!.tracks[0]!.mute).toBe(true);
    });

    it('bumps docVersion when a song is loaded (the crash backup must arm)', () => {
        // The emergency crash backup schedules off getDocumentVersion(); loading
        // a starter IS a document change, or a SIGKILL right after "Start from …"
        // has nothing to restore (the N2 native journey reproduced that loss).
        const initialVersion = store().docVersion;
        store().setArrangement(seed);
        expect(store().docVersion).toBe(initialVersion + 1);
    });

    it('bumps docVersion on apply/undo/redo but not transport or selection', () => {
        const initialVersion = store().docVersion;
        const trackId = store().arrangement!.tracks[0]!.id!;

        store().selectClip(store().arrangement!.tracks[0]!.clips[0]!.id!);
        store().seek(120);
        store().play();
        store().stop();
        expect(store().docVersion).toBe(initialVersion);

        store().apply({ kind: 'setTrackMute', trackId, mute: true });
        expect(store().docVersion).toBe(initialVersion + 1);
        store().undo();
        expect(store().docVersion).toBe(initialVersion + 2);
        store().redo();
        expect(store().docVersion).toBe(initialVersion + 3);
    });

    it('keeps previews out of the document and history, and records once on commit', () => {
        vi.useFakeTimers();
        store().play();
        const initialVersion = store().docVersion;
        const initialUndoDepth = useHistoryStore.getState().cursor;
        const trackId = store().arrangement!.tracks[0]!.id!;
        const verb = { kind: 'setTrackMute', trackId, mute: true } as const;

        store().apply(verb, { preview: true });
        store().apply(verb, { preview: true });
        expect(store().docVersion).toBe(initialVersion);
        expect(useHistoryStore.getState().cursor).toBe(initialUndoDepth);

        store().apply(verb);
        expect(store().docVersion).toBe(initialVersion + 1);
        expect(useHistoryStore.getState().cursor).toBe(initialUndoDepth + 1);
        // The engine plays the edited song from its next block: the transport is not restarted.
        expect(core.play).toHaveBeenCalledTimes(1);
        expect(store().isPlaying).toBe(true);

        store().undo();
        expect(store().arrangement!.tracks[0]!.mute).toBeUndefined();
    });

    it('a new edit clears the redo branch (linear history)', () => {
        const trackId = store().arrangement!.tracks[0]!.id!;
        store().apply({ kind: 'setTrackMute', trackId, mute: true });
        store().undo();
        expect(store().canRedo()).toBe(true);
        store().apply({ kind: 'setTempo', tempoBpm: 90 });
        expect(store().canRedo()).toBe(false);
    });

    it('apply with a fresh clip via mintId round-trips through undo', () => {
        const trackId = store().arrangement!.tracks[0]!.id!;
        const clipId = store().mintId('clip');
        store().apply({
            kind: 'addClip',
            trackId,
            clip: { id: clipId, sourceId: 'midi', startTick: 1920, lengthTick: 240 },
        });
        expect(store().arrangement!.tracks[0]!.clips).toHaveLength(2);
        store().undo();
        expect(store().arrangement!.tracks[0]!.clips).toHaveLength(1);
    });

    it('mintId never repeats and never collides with existing ids', () => {
        const ids = new Set<string>();
        for (let i = 0; i < 100; i++) ids.add(store().mintId('x'));
        expect(ids.size).toBe(100);
    });

    it('transport intent stays pending until frames confirm, then freezes on stop', () => {
        store().seek(1920);
        expect(store().currentTick()).toBe(0);
        expect(store().transportPending).toBe('seek');
        engine({ sample: 48_000, tick: 1920, bar: 1, beat: 3, phase: 0, motion: 0, rec: false, loop_on: false });
        expect(store().currentTick()).toBe(1920);
        store().play();
        expect(store().isPlaying).toBe(true);
        expect(store().transportPending).toBe('play');
        engine({ sample: 48_000, tick: 1920, bar: 1, beat: 3, phase: 0, motion: 1, rec: false, loop_on: false });
        expect(store().transportPending).toBeNull();
        store().stop();
        expect(store().isPlaying).toBe(false);
        expect(store().transportPending).toBe('stop');
        engine({ sample: 60_000, tick: 2400, bar: 1, beat: 3, phase: 0, motion: 1, rec: false, loop_on: false });
        expect(store().playheadTick).toBe(1920);
        engine({ sample: 48_128, tick: 1925, bar: 1, beat: 3, phase: 0, motion: 0, rec: false, loop_on: false });
        expect(store().transportPending).toBeNull();
        const frozen = store().playheadTick;
        engine({ sample: 70_000, tick: 2800, bar: 1, beat: 3, phase: 0, motion: 1, rec: false, loop_on: false });
        expect(store().playheadTick).toBe(frozen);
    });

    it('seek clamps to the arrangement length (playhead never runs off the ruler)', () => {
        store().seek(10_000_000);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), 3840);
        expect(store().pendingSeekSample).toBe(96_000);
        store().seek(-500);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), 0);
        expect(store().pendingSeekSample).toBe(0);
    });

    describe('transport honesty (playback stays in sync)', () => {
        it('auto-stops at the end of the song — isPlaying never lies', () => {
            vi.useFakeTimers();
            store().play();
            expect(store().isPlaying).toBe(true);
            // Advance well past the song + release tail: the end-timer fires stop().
            vi.advanceTimersByTime(60_000);
            expect(store().isPlaying).toBe(false);
        });

        it('TL-01 keeps a real loop range rolling past the non-loop end watchdog', () => {
            vi.useFakeTimers();
            store().setArrangement({ ...seed, locations: [{ id: 'loop-1', kind: 'loop', name: 'Loop', startTick: 0, endTick: 1920 }] });
            store().setLoopEnabled(true);
            store().play();
            vi.advanceTimersByTime(60_000);
            expect(store().isPlaying).toBe(true);
        });

        it('loop enabled without a range still stops honestly at song end', () => {
            vi.useFakeTimers();
            store().setLoopEnabled(true);
            store().play();
            vi.advanceTimersByTime(60_000);
            expect(store().isPlaying).toBe(false);
        });

        it('keeps the end watchdog armed across loop toggles during playback without a range', () => {
            vi.useFakeTimers();
            store().play();
            vi.advanceTimersByTime(100);
            store().setLoopEnabled(true);
            vi.advanceTimersByTime(60_000);
            expect(store().isPlaying).toBe(false);

            store().seek(0);
            engine({ sample: 0, tick: 0, bar: 1, beat: 1, phase: 0, motion: 0, rec: false, loop_on: false });
            store().play();
            store().setLoopEnabled(true);
            store().setLoopEnabled(false);
            vi.advanceTimersByTime(60_000);
            expect(store().isPlaying).toBe(false);
        });

        it('freezes at an engine-reported song end and cancels the later watchdog', () => {
            vi.useFakeTimers();
            store().play();
            engine({ sample: 96_000, tick: 3840, bar: 2, beat: 1, phase: 0, motion: 0, rec: false, loop_on: false });
            const frozen = store().playheadTick;
            vi.advanceTimersByTime(60_000);
            expect(store().isPlaying).toBe(false);
            expect(store().playheadTick).toBe(frozen);
            expect(core.seek).not.toHaveBeenCalled();
        });

        it('tears down a partially started transport when play throws', () => {
            core.play.mockImplementationOnce(() => { throw new Error('published then failed'); });
            store().play();
            expect(core.pause).toHaveBeenCalled();
            expect(store().isPlaying).toBe(false);
            expect(store().transportPending).toBeNull();
            expect(store().transportError).toContain('published then failed');
        });

        it('accepts count-in as a valid play acknowledgement', () => {
            vi.useFakeTimers();
            store().play();
            engine({ sample: 0, tick: 0, bar: 1, beat: 1, phase: 0, motion: 5, rec: false, loop_on: false });
            vi.advanceTimersByTime(2_000);
            expect(store().transportPending).toBeNull();
            expect(store().transportError).toBeNull();
        });

        it('TL-15 clears a failed seek honestly while preserving the last confirmed tick', () => {
            core.seek.mockImplementationOnce(() => { throw new Error('bridge unavailable'); });
            store().seek(480);
            expect(store().transportPending).toBeNull();
            expect(store().playheadTick).toBe(0);
            expect(store().transportError).toContain('bridge unavailable');
        });

        it('accepts a seek acknowledgement within one engine block', () => {
            store().seek(480);
            engine({ sample: 12_128, tick: 480, bar: 1, beat: 1, phase: 0.5, motion: 0, rec: false, loop_on: false });
            expect(store().transportPending).toBeNull();
        });

        it('an edit while playing does not restart the transport', () => {
            vi.useFakeTimers();
            store().play();
            core.play.mockClear();
            const trackId = store().arrangement!.tracks[0]!.id!;
            store().apply({ kind: 'setTrackMute', trackId, mute: true });
            expect(store().isPlaying).toBe(true);
            expect(store().arrangement!.tracks[0]!.mute).toBe(true);
            expect(core.play).not.toHaveBeenCalled();
            expect(core.seek).not.toHaveBeenCalled();
            expect(core.pause).not.toHaveBeenCalled();
        });

        it('a rolling seek keeps the button active but waits for the engine jump', () => {
            vi.useFakeTimers();
            store().play();
            store().seek(480);
            expect(store().isPlaying).toBe(true);
            expect(store().playheadTick).toBe(0);
            engine({ sample: 12_000, tick: 480, bar: 1, beat: 1, phase: 0.5, motion: 1, rec: false, loop_on: false });
            expect(store().playheadTick).toBe(480);
        });
    });

    it('stores IDs allocated during a gesture in the committed document and after reload', () => {
        const original = store().arrangement!;
        const trackId = original.tracks[0]!.id!;
        store().beginGesture('copy');
        const firstId = store().mintId('clip');
        store().previewGesture({ kind: 'addClip', trackId, clip: { id: firstId, sourceId: 'midi', startTick: 100, lengthTick: 120 } });
        store().commitGesture();
        const saved = JSON.parse(JSON.stringify(store().arrangement)) as Arrangement;
        store().setArrangement(saved);
        expect(store().mintId('clip')).not.toBe(firstId);
    });

    it('keeps nested UI gestures inside one outer transaction', () => {
        const trackId = store().arrangement!.tracks[0]!.id!;
        store().beginGesture('A');
        store().previewGesture({ kind: 'setTrackPan', trackId, pan: 0.5 });
        store().beginGesture('B');
        store().previewGesture({ kind: 'setTrackGain', trackId, gainDb: -6 });
        store().commitGesture();
        expect(useHistoryStore.getState().open).not.toBeNull();
        store().commitGesture();
        expect(store().arrangement!.tracks[0]!.pan).toBe(0.5);
        expect(store().arrangement!.tracks[0]!.gainDb).toBe(-6);
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('closes a velocity burst before a note drag so both edits stay undoable', () => {
        const trackId = store().arrangement!.tracks[0]!.id!;
        const burst = store().beginGesture('Adjust note velocity');
        store().previewGesture({ kind: 'setTrackPan', trackId, pan: 0.5 });
        store().commitGesture(burst);
        store().beginGesture('Move notes');
        store().previewGesture({ kind: 'setTrackGain', trackId, gainDb: -6 });
        store().commitGesture();

        expect(store().isGestureOpen()).toBe(false);
        expect(useHistoryStore.getState().open).toBeNull();
        expect(useHistoryStore.getState().cursor).toBe(2);
        store().undo();
        expect(store().arrangement!.tracks[0]!.gainDb).toBeUndefined();
        store().undo();
        expect(store().arrangement!.tracks[0]!.pan).toBeUndefined();
    });

    it('watchdog closes an ownerless gesture instead of wedging history', () => {
        vi.useFakeTimers();
        const trackId = store().arrangement!.tracks[0]!.id!;
        store().beginGesture('Orphan');
        store().previewGesture({ kind: 'setTrackPan', trackId, pan: 0.25 });

        vi.advanceTimersByTime(5_001);

        expect(store().isGestureOpen()).toBe(false);
        expect(useHistoryStore.getState().open).toBeNull();
        expect(store().arrangement!.tracks[0]!.pan).toBe(0.25);
        expect(logWarn).toHaveBeenCalledWith(expect.stringMatching(/watchdog/i), expect.anything());
    });

    it('queues an atomic edit behind a gesture, then records both as undoable entries', () => {
        const trackId = store().arrangement!.tracks[0]!.id!;
        store().beginGesture('A');
        store().previewGesture({ kind: 'setTrackPan', trackId, pan: 0.5 });
        store().apply({ kind: 'setTrackMute', trackId, mute: true });
        expect(store().arrangement!.tracks[0]!.pan).toBe(0.5);
        expect(store().arrangement!.tracks[0]!.mute).toBeUndefined();
        store().commitGesture();
        expect(store().arrangement!.tracks[0]!.pan).toBe(0.5);
        expect(store().arrangement!.tracks[0]!.mute).toBe(true);
        expect(useHistoryStore.getState().cursor).toBe(2);
        store().undo();
        expect(store().arrangement!.tracks[0]!.mute).toBeUndefined();
        store().undo();
        expect(store().arrangement!.tracks[0]!.pan).toBeUndefined();
    });

    it('rejects a queued edit wholly when the gesture deleted its target', () => {
        const clipId = store().arrangement!.tracks[0]!.clips[0]!.id!;
        store().beginGesture('Delete clip');
        store().previewGesture({ kind: 'removeClip', clipId });
        store().apply([{ kind: 'setClipMute', clipId, mute: true }, { kind: 'setTempo', tempoBpm: 222 }]);
        store().commitGesture();
        expect(store().arrangement!.tempoBpm).toBe(seed.tempoBpm);
        expect(store().transportError).toMatch(/rejected/i);
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('first Stop freezes and second Stop returns to the play origin', () => {
        store().seek(480);
        engine({ sample: 12_000, tick: 480, bar: 1, beat: 1, phase: 0.5, motion: 0, rec: false, loop_on: false });
        store().play();
        engine({ sample: 12_000, tick: 480, bar: 1, beat: 1, phase: 0.5, motion: 1, rec: false, loop_on: false });
        engine({ sample: 24_000, tick: 960, bar: 1, beat: 2, phase: 0, motion: 1, rec: false, loop_on: false });
        store().stop();
        expect(store().playheadTick).toBe(960);
        core.seek.mockClear();
        store().stop();
        expect(core.seek).toHaveBeenCalledTimes(1);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), 480);
        expect(store().pendingSeekSample).toBe(12_000);
    });

    it('seeks to bar 5 and starts playback from that parked playhead', () => {
        const midi = seed.sources!.midi!;
        if (midi.kind !== 'midi') throw new Error('fixture source must be MIDI');
        store().setArrangement({
            ...seed,
            sources: { midi: { ...midi, lengthTick: 20_000 } },
            tracks: [{ ...seed.tracks[0]!, clips: [{ ...seed.tracks[0]!.clips[0]!, lengthTick: 20_000 }] }],
        });
        const bar5 = 4 * 4 * seed.ppq!;
        store().seek(bar5);
        engine({ sample: 384_000, tick: bar5, bar: 5, beat: 1, phase: 0, motion: 0, rec: false, loop_on: false });
        store().play();
        expect(store().isPlaying).toBe(true);
        expect(store().playOriginTick).toBe(bar5);
    });

    it('starts from an in-flight seek target instead of the stale acknowledged playhead', () => {
        store().seek(1_920);
        expect(store().playheadTick).toBe(0);
        expect(store().transportPending).toBe('seek');
        store().play();
        expect(store().isPlaying).toBe(true);
        expect(store().playOriginTick).toBe(1_920);
        expect(core.play).toHaveBeenLastCalledWith(expect.anything(), 1_920);
    });

    it('play stop seek play uses the new seek point instead of rewinding', () => {
        store().play();
        engine({ sample: 24_000, tick: 960, bar: 1, beat: 2, phase: 0, motion: 1, rec: false, loop_on: false });
        store().stop();
        store().seek(1_920);
        engine({ sample: 48_000, tick: 1_920, bar: 1, beat: 3, phase: 0, motion: 0, rec: false, loop_on: false });
        store().play();
        expect(store().isPlaying).toBe(true);
        expect(store().playOriginTick).toBe(1_920);
    });

    it('an end-of-song halt freezes without arming the user-only second Stop rewind', () => {
        store().seek(480);
        engine({ sample: 12_000, tick: 480, bar: 1, beat: 1, phase: 0.5, motion: 0, rec: false, loop_on: false });
        store().setLoopEnabled(true);
        store().play();
        engine({ sample: 24_000, tick: 960, bar: 1, beat: 2, phase: 0, motion: 1, rec: false, loop_on: true });
        store().haltAtEnd();
        expect(store().playheadTick).toBe(960);
        expect(store().loopEnabled).toBe(true);
        core.seek.mockClear();
        store().stop();
        expect(core.seek).not.toHaveBeenCalled();
        expect(store().loopEnabled).toBe(true);
    });

    it('clamps tempo through the document verb path', () => {
        store().setTempo(999);
        expect(store().arrangement!.tempoBpm).toBe(300);
        store().setTempo(1);
        expect(store().arrangement!.tempoBpm).toBe(20);
    });

    it('TL-16 enters recording only after the engine start succeeds', async () => {
        const trackId = store().arrangement!.tracks[0]!.id!;
        store().armTrack(trackId, true);
        core.record.mockImplementationOnce(() => { throw new Error('publish rejected'); });
        await store().record();
        expect(store().isRecording).toBe(false);
        expect(store().isPlaying).toBe(false);
        expect(store().transportPending).toBeNull();
        expect(store().recordError).toContain('publish rejected');
    });

    it('a take that runs to the song end is finalized even after a gesture re-armed the end mid-take', async () => {
        vi.useFakeTimers();
        const trackId = store().arrangement!.tracks[0]!.id!;
        store().armTrack(trackId, true);
        await store().record();
        expect(store().isRecording).toBe(true);

        // A mixer gesture committed while recording re-arms the end of the
        // song with `haltAtEnd` as its callback.
        store().beginGesture('pan');
        store().previewGesture({ kind: 'setTrackPan', trackId, pan: 0.5 });
        store().commitGesture();

        // A take on the core records on past the song's end until Stop; when
        // the end halt does reach a take, it finishes it rather than leaving
        // a recording no Stop can reach (`stop()` bails on !isPlaying).
        store().haltAtEnd();
        expect(store().isPlaying).toBe(false);
        expect(store().isRecording).toBe(false);
        expect(store().recordStartTick).toBeNull();
        expect(store().recordingBindings).toEqual([]);
        expect(store().transportPending).toBe('stop');
        expect(core.stopRecording).toHaveBeenCalledTimes(1);
        expect(core.pause).not.toHaveBeenCalled();
    });

    it('TL-17 a take stopped as another song opens leaves no stale error on the new song', async () => {
        vi.useFakeTimers();
        const trackId = store().arrangement!.tracks[0]!.id!;
        store().armTrack(trackId, true);
        await store().record();
        expect(store().isRecording).toBe(true);
        // Stop the take; the engine has not answered yet.
        await store().record();
        expect(core.stopRecording).toHaveBeenCalledTimes(1);
        expect(store().transportPending).toBe('stop');
        store().setArrangement({ ...seed, name: 'replacement' });
        // The old take's unanswered stop belongs to the old song's generation.
        vi.advanceTimersByTime(2_000);
        expect(store().arrangement!.name).toBe('replacement');
        expect(store().transportError).toBeNull();
        expect(store().transportAwaitedCommand).toBeNull();
        expect(store().isRecording).toBe(false);
    });
});

describe('arrangementStore — playing and recording on the core transport', () => {
    // One bar of 4/4 at 120 BPM: the song ends two seconds after it starts.
    let core: ReturnType<typeof driver>;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
        core = driver();
        setSongTransportDriver(core as unknown as SongTransportDriver);
        store().setArrangement({ ...seed, timeSignature: [4, 4] });
    });
    afterEach(() => {
        store().stop();
        // The count-in is the transport's, kept across documents.
        store().setCountIn(0);
        setSongTransportDriver(null);
        store().setArrangement(null);
        vi.useRealTimers();
    });

    const trackId = () => store().arrangement!.tracks[0]!.id!;

    /** Record from where the playhead stands, the track armed. */
    const recording = async () => {
        expect(store().armTrack(trackId(), true).ok).toBe(true);
        await store().record();
        expect(store().isRecording).toBe(true);
    };

    /** The engine says its transport rolls at `tick`. */
    const rollingAt = (tick: number) => {
        const sample = tickToSample(buildTempoMap(store().arrangement!), tick);
        store().receiveTransportFrame({ sample, tick, bar: 1, beat: 1, phase: 0, motion: 1, rec: true, loop_on: false });
    };

    it('ends a song after its count-in and its length, not its length alone', () => {
        store().setCountIn(2);
        store().play();
        // Two bars of count-in take four seconds; the song two more.
        vi.advanceTimersByTime(2500);
        expect(core.pause).not.toHaveBeenCalled();
        expect(store().isPlaying).toBe(true);
        vi.advanceTimersByTime(4000);
        expect(core.pause).toHaveBeenCalled();
    });

    it('ends a song played without a count-in at its length', () => {
        store().play();
        vi.advanceTimersByTime(2200);
        expect(core.pause).toHaveBeenCalled();
    });

    it('records on past the end of the song when the song is edited meanwhile', async () => {
        await recording();
        rollingAt(0);
        store().apply({ kind: 'setTrackName', trackId: trackId(), name: 'Renamed' });
        vi.advanceTimersByTime(5000);
        expect(core.stopRecording).not.toHaveBeenCalled();
        expect(core.pause).not.toHaveBeenCalled();
        expect(store().isRecording).toBe(true);
    });

    it('records from a seek the engine has not answered yet', async () => {
        store().seek(1920);
        await recording();
        expect(core.record).toHaveBeenCalledWith(expect.anything(), 1920, undefined);
    });

    it('shows the playhead past the end of the song while it records', async () => {
        await recording();
        // Three seconds in, on a song of two.
        rollingAt(5760);
        expect(store().playheadTick).toBe(5760);
        expect(store().currentTick()).toBeGreaterThanOrEqual(5760);
    });

    it('keeps the end of the song for ordinary playback', () => {
        store().play();
        rollingAt(5760);
        expect(store().playheadTick).toBe(3840);
    });

    it('ends a looped song at its end once the punch takes its loop away', () => {
        store().setArrangement({ ...seed, timeSignature: [4, 4], locations: [{ id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 1920 }, { id: 'punch', name: 'Punch', kind: 'punch', startTick: 0, endTick: 960 }] });
        store().setLoopEnabled(true);
        store().play();
        vi.advanceTimersByTime(3000);
        expect(core.pause).not.toHaveBeenCalled();
        store().setPunchEnabled(true);
        expect(core.loop).toHaveBeenLastCalledWith(expect.anything(), false);
        vi.advanceTimersByTime(2200);
        expect(core.pause).toHaveBeenCalled();
    });
});
