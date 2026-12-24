/**
 * The arrangement on a real engine: `oj serve` on a patch with a held
 * transport, muted on the null device, with the graph store attached as the
 * page attaches it. Edits made through the arrangement store's verbs reach
 * the song file beside the patch and are undone through its history; a track
 * gets its `timeline.track` node and a voice; another client's change comes
 * back; play moves the playhead from the engine's transport; and the song
 * is there again after the engine restarts.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import type { Arrangement } from '../../song/types';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { setCoreTempo } from '../coreTransport';
import { tempoAt } from '../../song/tempoMap';
import { docFromLines } from '../protocol';
import { NodeSocket } from './nodeSocket';
import { OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | false, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(20);
    }
}

/**
 * The undo step of a take the engine recorded, once it is there. The engine
 * says a pass's `song` ops and then `took`, and the page records the step on
 * `took`: the clip can be in the arrangement a moment before its step is
 * (the two lines may arrive apart), and an undo in between undoes the step
 * before it. Waits for exactly one step past `cursor`, the history's cursor
 * before the take.
 */
function takeStep(cursor: number) {
    return until('the take\'s undo step', () => {
        const history = useHistoryStore.getState();
        const step = history.entries[cursor];
        return history.cursor === cursor + 1 && step?.label.startsWith('Record ') ? step : undefined;
    });
}

const SKETCH: Arrangement = {
    name: 'Sketch',
    tempoBpm: 120,
    ppq: 960,
    timeSignature: [4, 4],
    graph: { nodes: [], connections: [] },
    sources: {
        'src:midi:m0': {
            id: 'src:midi:m0',
            kind: 'midi',
            name: 'Riff',
            lengthTick: 3840,
            notes: [
                { id: 'src:midi:m0.n0', tick: 0, durTick: 480, pitch: 48, vel: 100 },
                { id: 'src:midi:m0.n1', tick: 960, durTick: 480, pitch: 52, vel: 100 },
            ],
        },
    },
    tracks: [{ id: 'track-1', name: 'Track 1', ref: 'track-1', clips: [{ id: 'clip-1', sourceId: 'src:midi:m0', startTick: 0, lengthTick: 3840 }] }],
};

describe.skipIf(SKIP)('the arrangement on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let page: CoreSession;
    let other: CoreSession;
    let binding: CoreGraphBinding;

    const songFile = () => (existsSync(`${patchFile}.song`) ? docFromLines(readFileSync(`${patchFile}.song`, 'utf8').split('\n')) : null);
    const patchNow = () => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));

    const serve = async () => {
        rmSync(`${patchFile}.ws`, { force: true });
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore' });
        return until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
    };

    const open = async () => {
        const [url, word] = await serve();
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        await page.connect();
        await binding.idle();
        other = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
    };

    const close = async () => {
        if (page?.status === 'live') await page.request('stop');
        other?.close();
        page?.close();
        binding?.detach();
        engine?.kill();
        await wait(200);
    };

    beforeAll(async () => {
        useArrangementStore.getState().setArrangement(null);
        dir = mkdtempSync(join(tmpdir(), 'oj-song-'));
        patchFile = join(dir, 'song.oj');
        writeFileSync(patchFile, 'node clock ctl.transport bpm=120 autoplay=0\n');
        await open();
        useHistoryStore.getState().clear();
    }, 90_000);

    afterAll(async () => {
        await close();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('writes a new song beside the patch, and gives its track a node and a voice', async () => {
        // No song file: no arrangement, and the empty page offers to start one.
        await wait(300);
        expect(useArrangementStore.getState().arrangement).toBeNull();
        useArrangementStore.getState().setArrangement(SKETCH);
        const song = await until('the song file', () => (songFile()?.nodes.get('clip-1') ? songFile()! : undefined));
        expect(song.nodes.get('track-1')?.kind).toBe('track');
        expect(song.nodes.get('src_3amidi_3am0.n1')?.sets.get('key')).toBe('52');
        // The track is played by its own node, which follows the patch's one transport.
        const patch = await until('the track node and its wires', () => {
            const now = patchNow();
            return now.nodes.get('track-1')?.kind === 'timeline.track' && now.wires.has('track-1-out.audio') ? now : undefined;
        });
        expect(patch.wires.get('track-1-voice.notes')).toBe('track-1.notes');
        expect(patch.wires.get('track-1.clock')).toBe('clock.beat');
        expect(patch.nodes.has('transport')).toBe(false);
        // The lane knows its instrument once the patch has it.
        await until('the track bound', () => useArrangementStore.getState().arrangement?.tracks[0]?.ref === 'track-1-voice');
    });

    it('moves a clip and edits a note through the store, each one step of undo', async () => {
        const store = useArrangementStore.getState();
        store.apply({ kind: 'moveClip', clipId: 'clip-1', startTick: 1920 });
        await until('the clip moved in the file', () => songFile()?.nodes.get('clip-1')?.sets.get('at') === '1920');
        store.apply({ kind: 'editNote', noteId: 'src:midi:m0.n0', patch: { pitch: 55 } });
        await until('the note changed in the file', () => songFile()?.nodes.get('src_3amidi_3am0.n0')?.sets.get('key') === '55');
        useArrangementStore.getState().undo();
        await until('the note back', () => songFile()?.nodes.get('src_3amidi_3am0.n0')?.sets.get('key') === '48');
        useArrangementStore.getState().undo();
        await until('the clip back', () => songFile()?.nodes.get('clip-1')?.sets.get('at') === '0');
        useArrangementStore.getState().redo();
        await until('the clip moved again', () => songFile()?.nodes.get('clip-1')?.sets.get('at') === '1920');
    });

    it('takes in what another client changes, without an undo step of its own', async () => {
        const before = useHistoryStore.getState().canUndo();
        expect((await other.request('song set clip-1.len 1920')).ok).toBe(true);
        await until('the clip shorter here', () => useArrangementStore.getState().arrangement?.tracks[0]?.clips[0]?.lengthTick === 1920);
        expect(useHistoryStore.getState().canUndo()).toBe(before);
        // And the next edit here starts from it.
        useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: 'track-1', name: 'Bass' });
        await until('the name in the file', () => songFile()?.nodes.get('track-1')?.sets.get('name') === '"Bass"');
        expect(songFile()?.nodes.get('clip-1')?.sets.get('len')).toBe('1920');
    });

    it('keeps the song nodes the arrangement does not show when it edits', async () => {
        // Another client writes a clip on a track that is not there and a
        // note of a source that is not there: the song takes them, the
        // arrangement cannot show them.
        expect((await other.request('song node lost-clip clip track="gone" source="src_3amidi_3am0" at=0 len=960')).ok).toBe(true);
        expect((await other.request('song node stray note of="nowhere" at=0 len=480 key=50')).ok).toBe(true);
        await until('both in the page\'s song', () => page.song.nodes.has('lost-clip') && page.song.nodes.has('stray'));
        await wait(200);
        useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: 'track-1', name: 'Bass 2' });
        await until('the name in the file', () => songFile()?.nodes.get('track-1')?.sets.get('name') === '"Bass 2"');
        await wait(300);
        const song = songFile()!;
        expect(song.nodes.get('lost-clip')?.sets.get('track')).toBe('"gone"');
        expect(song.nodes.get('stray')?.sets.get('of')).toBe('"nowhere"');
        // Put the song back as the tests after this one expect it.
        expect((await other.request('song del lost-clip')).ok).toBe(true);
        expect((await other.request('song del stray')).ok).toBe(true);
        useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: 'track-1', name: 'Bass' });
        await until('the name back', () => songFile()?.nodes.get('track-1')?.sets.get('name') === '"Bass"' && !songFile()?.nodes.has('stray'));
    });

    it('plays on the patch\'s transport, and the playhead follows it', async () => {
        const store = useArrangementStore.getState();
        store.seek(960);
        for (let tries = 0; !(await other.transport('', 'clock')).lines[0]?.rest.includes('position=1.000000'); tries++) {
            if (tries > 500) throw new Error('timed out waiting for the transport at beat 1');
            await wait(20);
        }
        store.play();
        await until('the transport plays', () => useArrangementStore.getState().transportPending === null && useArrangementStore.getState().isPlaying);
        const first = useArrangementStore.getState().playheadTick;
        await until('the playhead moves', () => useArrangementStore.getState().playheadTick > first + 240);
        useArrangementStore.getState().stop();
        await until('it pauses', () => !useArrangementStore.getState().isPlaying && useArrangementStore.getState().transportPending === null);
        const status = (await other.transport('', 'clock')).lines[0]!.rest;
        expect(status).toMatch(/^clock paused /);
    });

    it('records what is played into an armed track as a take, one step of undo', async () => {
        const store = useArrangementStore.getState();
        expect(store.armTrack('track-1', true)).toEqual({ ok: true });
        // Armed on its node, with a keys.in made and wired into its input.
        const patch = await until('the track armed and wired', () => {
            const now = patchNow();
            return now.nodes.get('track-1')?.sets.get('arm') === '1' && now.wires.has('track-1.input') ? now : undefined;
        });
        const keys = patch.wires.get('track-1.input')!.split('.')[0]!;
        expect(patch.nodes.get(keys)?.kind).toBe('keys.in');
        await until('armed here', () => useArrangementStore.getState().armedTrackIds.includes('track-1'));
        store.seek(0);
        for (let tries = 0; !(await other.transport('', 'clock')).lines[0]?.rest.includes('position=0.000000'); tries++) {
            if (tries > 500) throw new Error('timed out waiting for the transport at beat 0');
            await wait(20);
        }
        const tookLines: string[] = [];
        const offTook = other.on('took', (track, clip) => tookLines.push(`${track} ${clip}`));
        const steps = useHistoryStore.getState().cursor;
        await useArrangementStore.getState().record();
        expect(useArrangementStore.getState().isRecording).toBe(true);
        for (let tries = 0; !(await other.transport('', 'clock')).lines[0]?.rest.startsWith('clock playing'); tries++) {
            if (tries > 500) throw new Error('timed out waiting for the transport to play');
            await wait(20);
        }
        // Played by another client, as the page's keys or a controller would.
        expect((await other.note(`note ${keys} on 60 1`)).ok).toBe(true);
        await wait(300);
        expect((await other.note(`note ${keys} off 60`)).ok).toBe(true);
        await wait(200);
        useArrangementStore.getState().stop();
        expect(useArrangementStore.getState().isRecording).toBe(false);
        const take = await until('the take in the arrangement', () => {
            const clips = useArrangementStore.getState().arrangement?.tracks[0]?.clips ?? [];
            return clips.find((clip) => clip.name === 'Take 1');
        });
        // `took` comes after the clip's ops, to this page and to the other client.
        expect((await takeStep(steps)).label).toBe('Record Take 1');
        await until('the other client told', () => tookLines.length > 0);
        offTook();
        expect(tookLines).toHaveLength(1);
        expect(take.startTick).toBe(0);
        const source = useArrangementStore.getState().arrangement!.sources![take.sourceId] as { notes: Array<{ pitch: number; durTick: number }> };
        expect(source.notes.map((note) => note.pitch)).toEqual([60]);
        expect(source.notes[0]!.durTick).toBeGreaterThan(300);
        // It lies over no other clip (the riff starts at beat 2): no layer.
        expect(take.layerIndex).toBeUndefined();
        // One undo takes the take out of the song, and redo puts it back.
        const clipNode = [...songFile()!.nodes].find(([, n]) => n.kind === 'clip' && n.sets.get('name') === '"Take 1"')![0];
        useArrangementStore.getState().undo();
        await until('the take gone from the file', () => !songFile()?.nodes.has(clipNode));
        useArrangementStore.getState().redo();
        await until('the take back in the file', () => songFile()?.nodes.has(clipNode));
        useArrangementStore.getState().undo();
        await until('the take gone again', () => !songFile()?.nodes.has(clipNode));
        // Disarmed, the track's node says so.
        expect(useArrangementStore.getState().armTrack('track-1', false).ok).toBe(true);
        await until('disarmed', () => patchNow().nodes.get('track-1')?.sets.get('arm') === '0');
    });

    it('records the sound of a track armed for audio into an audio clip, one step of undo', async () => {
        const store = useArrangementStore.getState();
        expect(store.armTrack('track-1', true, 'audio')).toEqual({ ok: true });
        // A recorder fed by the input, started and stopped by the track's passes.
        const patch = await until('the recorder wired', () => {
            const now = patchNow();
            return now.nodes.get('track-1')?.sets.get('arm') === '1' && now.wires.has('track-1-rec.start') ? now : undefined;
        });
        expect(patch.wires.get('track-1-rec.stop')).toBe('track-1.stop');
        expect(patch.nodes.get(patch.wires.get('track-1-rec.audio')!.split('.')[0]!)?.kind).toBe('audio.in');
        await until('armed here', () => useArrangementStore.getState().armedTrackIds.includes('track-1'));
        // The track shows its recorder, and records sound.
        await until('an audio track', () => useArrangementStore.getState().arrangement?.tracks[0]?.ref === 'track-1-rec');
        store.seek(0);
        for (let tries = 0; !(await other.transport('', 'clock')).lines[0]?.rest.includes('position=0.000000'); tries++) {
            if (tries > 500) throw new Error('timed out waiting for the transport at beat 0');
            await wait(20);
        }
        const steps = useHistoryStore.getState().cursor;
        await useArrangementStore.getState().record();
        await wait(500);
        useArrangementStore.getState().stop();
        const take = await until('the sound in the arrangement', () => {
            const arr = useArrangementStore.getState().arrangement;
            const clips = arr?.tracks[0]?.clips ?? [];
            return clips.find((clip) => arr?.sources?.[clip.sourceId]?.kind === 'audio');
        });
        expect((await takeStep(steps)).label).toBe(`Record ${take.name ?? 'take'}`);
        const source = useArrangementStore.getState().arrangement!.sources![take.sourceId]!;
        expect(source.kind).toBe('audio');
        if (source.kind !== 'audio') return;
        expect(take.sourceId).toBe(`src:audio:${source.assetId}`);
        expect(source.sampleRate).toBe(48000);
        expect(source.frames).toBeGreaterThan(4800);
        expect(source.peaks).toHaveLength(512);
        expect(take.startTick).toBe(0);
        // It ends before the riff at beat 2: no layer.
        expect(take.layerIndex).toBeUndefined();
        // The clip is as long as the sound, to a block.
        const ticks = (source.frames / 24000) * 960;
        expect(Math.abs(take.lengthTick - ticks)).toBeLessThanOrEqual(3);
        // One undo takes it out of the song, redo puts it back.
        const clipNode = [...songFile()!.nodes].find(([, n]) => n.kind === 'clip' && n.sets.get('source')?.includes('src_3aaudio'))![0];
        useArrangementStore.getState().undo();
        await until('the sound gone from the file', () => !songFile()?.nodes.has(clipNode));
        useArrangementStore.getState().redo();
        await until('the sound back in the file', () => songFile()?.nodes.has(clipNode));
        // Left as it was found, for the tests that follow.
        useArrangementStore.getState().undo();
        await until('the sound gone again', () => !songFile()?.nodes.has(clipNode));
        expect(useArrangementStore.getState().armTrack('track-1', false).ok).toBe(true);
        await until('disarmed', () => patchNow().nodes.get('track-1')?.sets.get('arm') === '0');
        // Its recorder taken away on the canvas, it is the instrument's track again.
        expect((await other.edit(['del track-1-rec'])).ok).toBe(true);
        await until('a MIDI track again', () => useArrangementStore.getState().arrangement?.tracks[0]?.ref === 'track-1-voice');
    }, 60_000);

    it('goes at the tempo the page shows wherever the song is, and is one step of undo', async () => {
        const store = useArrangementStore.getState();
        const tempos = [{ tick: 0, bpm: 120 }, { tick: 3840, bpm: 120, glide: true }, { tick: 7680, bpm: 60 }];
        store.apply({ kind: 'setTempos', tempos });
        await until('the map in the patch', () => patchNow().nodes.get('clock')?.sets.get('map') === '"tempo 0 120; tempo 4 120 ->; tempo 8 60"');
        const status = async (beat: number) => {
            store.seek(beat * 960);
            for (let tries = 0; tries < 500; tries++) {
                const said = (await other.transport('', 'clock')).lines[0]?.rest ?? '';
                // A beat within a glide lies between two frames.
                if (Math.abs(Number(/ position=(\S+)/.exec(said)?.[1]) - beat) < 0.001) return said;
                await wait(20);
            }
            throw new Error(`timed out waiting for the transport at beat ${beat}`);
        };
        for (const beat of [2, 6, 8, 10]) {
            const said = await status(beat);
            const arr = useArrangementStore.getState().arrangement!;
            expect(Number(/ bpm=(\S+)/.exec(said)![1])).toBeCloseTo(tempoAt(arr, beat * 960), 2);
            expect(arr.tempos).toEqual(tempos);
        }
        // Pulled up as a whole from the pill, at its slow end.
        await setCoreTempo(binding, 90);
        await until('the song faster', () => patchNow().nodes.get('clock')?.sets.get('map') === '"tempo 0 180; tempo 4 180 ->; tempo 8 90"');
        useArrangementStore.getState().undo();
        useArrangementStore.getState().undo();
        await until('one tempo again', () => !patchNow().nodes.get('clock')?.sets.has('map') && patchNow().nodes.get('clock')?.sets.get('bpm') === '120');
        expect((await status(1)).includes(' bpm=120')).toBe(true);
        expect(useArrangementStore.getState().arrangement!.tempos).toBeUndefined();
        store.seek(0);
        // For the restart below.
        store.apply({ kind: 'setTempos', tempos });
        await until('the map again', () => patchNow().nodes.get('clock')?.sets.has('map'));
    });

    it('turns the click and the count-in on through the transport', async () => {
        const store = useArrangementStore.getState();
        store.setClick(true);
        // A click that follows the transport, and one heard only while it counts in;
        // with the click on, only the count-in's own output is muted.
        const mutedOuts = (doc: ReturnType<typeof patchNow>) => [...doc.nodes.entries()].filter(([, n]) => n.kind === 'audio.out' && n.sets.get('mute') === '1').map(([id]) => id);
        const patch = await until('the click made', () => {
            const now = patchNow();
            const counted = [...now.wires].some(([to, from]) => from === 'clock.counting' && to.endsWith('.level'));
            const clicks = [...now.nodes.values()].filter((n) => n.kind === 'audio.click').length;
            return counted && clicks === 2 && mutedOuts(now).length === 1 ? now : undefined;
        });
        const countOut = [...patch.wires].filter(([to, from]) => from === 'count-in.audio' && to.endsWith('.audio')).map(([to]) => to.split('.')[0]);
        expect(mutedOuts(patch)).toEqual(countOut);
        await until('the click on here', () => useArrangementStore.getState().clickEnabled);
        store.setCountIn(1);
        for (let tries = 0; !(await other.transport('', 'clock')).lines[0]?.rest.includes('count=1'); tries++) {
            if (tries > 500) throw new Error('timed out waiting for the count-in');
            await wait(20);
        }
        await until('the count-in here', () => useArrangementStore.getState().countInBars === 1);
        store.setCountIn(0);
        store.setClick(false);
        await until('the click off here', () => !useArrangementStore.getState().clickEnabled);
        for (let tries = 0; !(await other.transport('', 'clock')).lines[0]?.rest.includes('count=0'); tries++) {
            if (tries > 500) throw new Error('timed out waiting for no count-in');
            await wait(20);
        }
    });

    it('has the song again after the engine restarts', async () => {
        await close();
        useArrangementStore.getState().setArrangement(null);
        await open();
        const arr = await until('the song read again', () => useArrangementStore.getState().arrangement ?? undefined);
        expect(arr.tracks.map((t) => [t.id, t.name, t.ref])).toEqual([['track-1', 'Bass', 'track-1-voice']]);
        expect(arr.tracks[0]!.clips[0]).toMatchObject({ id: 'clip-1', startTick: 1920, lengthTick: 1920 });
        expect((arr.sources!['src:midi:m0'] as { notes: unknown[] }).notes).toHaveLength(2);
        expect(arr.tempos).toEqual([{ tick: 0, bpm: 120 }, { tick: 3840, bpm: 120, glide: true }, { tick: 7680, bpm: 60 }]);
    }, 90_000);
});
