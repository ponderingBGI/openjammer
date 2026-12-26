import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSongTransportDriver, useArrangementStore, type SongTransportDriver } from '../arrangementStore';
import { beginSong } from '../../song/beginSong';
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

    it('transport intent stays pending until frames confirm, and Stop is back at once', () => {
        store().seek(1920);
        // Nothing plays: the playhead is where it was put, before the engine says so.
        expect(store().currentTick()).toBe(1920);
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
        // Back where play began, before the engine says so.
        expect(store().playheadTick).toBe(1920);
        expect(store().transportPending).toBe('seek');
        engine({ sample: 60_000, tick: 2400, bar: 1, beat: 3, phase: 0, motion: 1, rec: false, loop_on: false });
        expect(store().playheadTick).toBe(1920);
        engine({ sample: 48_000, tick: 1920, bar: 1, beat: 3, phase: 0, motion: 0, rec: false, loop_on: false });
        expect(store().transportPending).toBeNull();
        engine({ sample: 70_000, tick: 2800, bar: 1, beat: 3, phase: 0, motion: 1, rec: false, loop_on: false });
        expect(store().playheadTick).toBe(1920);
    });

    it('seek goes anywhere past the last clip, and never before zero', () => {
        store().seek(10_000_000);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), 10_000_000);
        expect(store().pendingSeekSample).toBe(250_000_000);
        store().seek(-500);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), 0);
        expect(store().pendingSeekSample).toBe(0);
    });

    it('with no song a seek keeps the place, and the song that begins later begins there', () => {
        store().setArrangement(null);
        store().seek(-500);
        expect(store().playheadTick).toBe(0);
        store().seek(7680);
        expect(store().playheadTick).toBe(7680);
        expect(store().playOriginTick).toBe(7680);
        expect(store().transportPending).toBeNull();
        expect(core.seek).not.toHaveBeenCalled();

        beginSong({ instrument: 'synth', also: [], name: 'Synth' });
        expect(store().arrangement!.tracks).toHaveLength(1);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), 7680);
        store().play();
        expect(core.play).toHaveBeenLastCalledWith(expect.anything(), 7680);
        expect(store().playOriginTick).toBe(7680);
    });

    it('a song that begins keeps what was done before it, and the time the patch is at', () => {
        store().setArrangement(null);
        useHistoryStore.getState().record([{ domain: 'core', verb: { lines: ['node a audio.gain'] } }], [{ domain: 'core', verb: { lines: ['del a'] } }], 'Add');
        Object.assign(core, { clock: () => ({ tempoBpm: 90, timeSignature: [3, 4] }) });
        beginSong();
        expect(store().arrangement).toMatchObject({ tempoBpm: 90, timeSignature: [3, 4] });
        expect(useHistoryStore.getState().entries.map((entry) => entry.label)).toEqual(['Add']);
        expect(useHistoryStore.getState().canUndo()).toBe(true);
    });

    describe('transport honesty (playback stays in sync)', () => {
        it('plays on past the end of the last clip until it is stopped, whatever the loop switch does', () => {
            vi.useFakeTimers();
            store().play();
            engine({ sample: 0, tick: 0, bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: false });
            vi.advanceTimersByTime(60_000);
            store().setLoopEnabled(true);
            store().setLoopEnabled(false);
            vi.advanceTimersByTime(60_000);
            expect(store().isPlaying).toBe(true);
            expect(core.pause).not.toHaveBeenCalled();
            expect(core.seek).not.toHaveBeenCalled();
        });

        it('stays where the engine says it stopped by itself', () => {
            store().play();
            engine({ sample: 0, tick: 0, bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: false });
            engine({ sample: 96_000, tick: 3840, bar: 2, beat: 1, phase: 0, motion: 0, rec: false, loop_on: false });
            expect(store().isPlaying).toBe(false);
            expect(store().playheadTick).toBe(3840);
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

    it('Stop returns at once to where the playhead was placed, and a second Stop does nothing', () => {
        store().seek(480);
        engine({ sample: 12_000, tick: 480, bar: 1, beat: 1, phase: 0.5, motion: 0, rec: false, loop_on: false });
        store().play();
        engine({ sample: 12_000, tick: 480, bar: 1, beat: 1, phase: 0.5, motion: 1, rec: false, loop_on: false });
        engine({ sample: 24_000, tick: 960, bar: 1, beat: 2, phase: 0, motion: 1, rec: false, loop_on: false });
        core.seek.mockClear();
        store().stop();
        expect(core.pause).toHaveBeenCalledTimes(1);
        expect(store().playheadTick).toBe(480);
        expect(store().currentTick()).toBe(480);
        expect(core.seek).toHaveBeenCalledTimes(1);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), 480);
        expect(store().pendingSeekSample).toBe(12_000);

        store().stop();
        expect(core.pause).toHaveBeenCalledTimes(1);
        expect(core.seek).toHaveBeenCalledTimes(1);
        expect(store().playOriginTick).toBe(480);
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

    it('starts from the place a seek asked for, before the engine answered it', () => {
        store().seek(1_920);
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

    it('Stop finishes a take, one edited meanwhile too, and is back where it began', async () => {
        const trackId = store().arrangement!.tracks[0]!.id!;
        store().seek(480);
        store().armTrack(trackId, true);
        await store().record();
        expect(store().isRecording).toBe(true);
        engine({ sample: 24_000, tick: 960, bar: 1, beat: 2, phase: 0, motion: 1, rec: true, loop_on: false });

        store().beginGesture('pan');
        store().previewGesture({ kind: 'setTrackPan', trackId, pan: 0.5 });
        store().commitGesture();
        expect(store().isRecording).toBe(true);

        store().stop();
        expect(store().isPlaying).toBe(false);
        expect(store().isRecording).toBe(false);
        expect(store().recordStartTick).toBeNull();
        expect(store().playheadTick).toBe(480);
        expect(core.stopRecording).toHaveBeenCalledTimes(1);
        // Ending the recording ends the playing: it is not paused besides.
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
        expect(store().transportPending).toBe('seek');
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
    // One bar of 4/4 at 120 BPM: its last clip ends two seconds after it starts.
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

    it('recorded into while it plays, Stop still returns to where the playhead was put', async () => {
        store().seek(960);
        store().play();
        rollingAt(3000);
        await recording();
        expect(core.record).toHaveBeenCalled();
        store().stop();
        expect(store().playheadTick).toBe(960);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), 960);
    });

    it('shows the playhead past the end of the song while it records', async () => {
        await recording();
        // Three seconds in, on a song of two.
        rollingAt(5760);
        expect(store().playheadTick).toBe(5760);
        expect(store().currentTick()).toBeGreaterThanOrEqual(5760);
    });

    it('shows the playhead past the end of the song as it plays', () => {
        store().play();
        rollingAt(5760);
        expect(store().playheadTick).toBe(5760);
        expect(store().currentTick()).toBeGreaterThanOrEqual(5760);
    });

    it('was at the end of the loop a moment before it came round, and in front of it only where it came from there', () => {
        store().setArrangement({ ...seed, timeSignature: [4, 4], locations: [{ id: 'loop', name: 'Loop', kind: 'loop', startTick: 3840, endTick: 7680 }] });
        const at = (tick: number) => engine({ sample: tick * 25, tick, bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: true });
        store().play();
        at(3800);
        at(3840 + 38.4);
        expect(store().currentTick(store().transportFrameAtMs! - 40)).toBeCloseTo(3801.6, 0);
        at(7600);
        at(3840 + 38.4);
        expect(store().currentTick(store().transportFrameAtMs! - 40)).toBeCloseTo(7641.6, 0);
        expect(store().currentTick(store().transportFrameAtMs! - 10)).toBeCloseTo(3859.2, 0);
    });

    it('goes on evenly where the loop comes round and that is read late', () => {
        const now = vi.spyOn(performance, 'now').mockReturnValue(10_000);
        store().setArrangement({ ...seed, timeSignature: [4, 4], locations: [{ id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 3840 }] });
        const at = (tick: number) => engine({ sample: tick * 25, tick, bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: true });
        store().play();
        at(3840 - 192);
        // 200 ms on in the song, and read 90 ms after that.
        now.mockReturnValue(10_290);
        at(192);
        expect(store().currentTick()).toBeCloseTo(192 + 90 * 1.92, -1);
        now.mockRestore();
    });

    it('knows where it was while the page stood still, and that it stopped for a moment itself', () => {
        const now = vi.spyOn(performance, 'now').mockReturnValue(10_000);
        const at = (tick: number) => engine({ sample: tick * 25, tick, bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: false });
        store().play();
        at(960);
        // Two words of the engine waited, and a note between them.
        now.mockReturnValue(10_500);
        at(960 + 192);
        expect(store().currentTick(10_120)).toBeCloseTo(960 + 120 * 1.92, -1);
        at(960 + 960);
        expect(store().currentTick()).toBeCloseTo(960 + 960, -1);
        // The sound was gone for half a second: the song is behind, and stays there.
        for (let ms = 1100; ms <= 1600; ms += 100) {
            now.mockReturnValue(10_000 + ms);
            at(960 + (ms - 500) * 1.92);
        }
        expect(store().currentTick()).toBeCloseTo(960 + 1100 * 1.92, -1);
        now.mockRestore();
    });

    it('is where it was put while it played, however near that is', () => {
        const now = vi.spyOn(performance, 'now').mockReturnValue(10_000);
        const at = (tick: number) => engine({ sample: tick * 25, tick, bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: false });
        store().play();
        at(960);
        now.mockReturnValue(10_100);
        store().seek(1056);
        at(1056);
        expect(store().currentTick()).toBe(1056);
        now.mockRestore();
    });

    it('was at the end of a loop from the start of the song too', () => {
        store().setArrangement({ ...seed, timeSignature: [4, 4], locations: [{ id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 3840 }] });
        const at = (tick: number) => engine({ sample: tick * 25, tick, bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: true });
        store().play();
        at(3800);
        at(38.4);
        expect(store().currentTick(store().transportFrameAtMs! - 40)).toBeCloseTo(3801.6, 0);
    });

    it('plays on without its loop once the punch takes it away', () => {
        store().setArrangement({ ...seed, timeSignature: [4, 4], locations: [{ id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 1920 }, { id: 'punch', name: 'Punch', kind: 'punch', startTick: 0, endTick: 960 }] });
        store().setLoopEnabled(true);
        store().play();
        engine({ sample: 0, tick: 0, bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: true });
        expect(store().loopEnabled).toBe(true);
        // The transport reads the switch when it is told: it has moved by then.
        const said: boolean[] = [];
        core.loop.mockImplementationOnce(() => said.push(store().loopEnabled));
        store().setPunchEnabled(true);
        expect(said).toEqual([false]);
        expect(store().loopEnabled).toBe(false);
        vi.advanceTimersByTime(60_000);
        expect(core.pause).not.toHaveBeenCalled();
        expect(store().isPlaying).toBe(true);
    });
});
