/**
 * Clip gain, fades and sound files on a real engine: `oj serve` on a patch
 * with a track, muted on the null device, the graph store attached as the
 * page attaches it. A WAV file dropped on the track is kept beside the patch,
 * read by the engine and put in the song as an `audio` source and a clip, one
 * step of undo; the clip's gain and fades go into the song file and back out
 * with undo; another client's fade comes back into the arrangement; and
 * `oj render` plays the clip through them, sample for sample.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dropSoundOnTrack, useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { docFromLines } from '../protocol';
import { readWav, writeWav } from '../coreSamples';
import { sha256Hex } from '../coreLive';
import { NodeSocket } from './nodeSocket';
import { OJ, engineEnv, skipWithoutOj } from './ojBinary';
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

/** At 120 BPM, a second at 48 kHz is two beats: 1,920 ticks. */
const RATE = 48_000;

describe.skipIf(SKIP)('clip gain, fades and sound files on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let page: CoreSession;
    let other: CoreSession;
    let binding: CoreGraphBinding;
    let hash = '';

    const songFile = () => (existsSync(`${patchFile}.song`) ? docFromLines(readFileSync(`${patchFile}.song`, 'utf8').split('\n')) : null);
    const clipNode = () => [...(songFile()?.nodes ?? [])].find(([, n]) => n.kind === 'clip');
    const arrangement = () => useArrangementStore.getState().arrangement;
    const clip = () => arrangement()?.tracks[0]?.clips[0];

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        useArrangementStore.getState().setArrangement(null);
        dir = mkdtempSync(join(tmpdir(), 'oj-clips-'));
        patchFile = join(dir, 'clips.oj');
        writeFileSync(patchFile, [
            'node clock ctl.transport bpm=120 autoplay=0',
            'node drums timeline.track',
            'node drums-out audio.out',
            'wire clock.beat -> drums.clock',
            'wire drums.audio -> drums-out.audio',
            '',
        ].join('\n'));
        writeFileSync(`${patchFile}.song`, 'node song song name="Clips" ppq=960\nnode drums track name="Drums" order=0\n');
        rmSync(`${patchFile}.ws`, { force: true });
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore', env: engineEnv({ OJ_STORE: '' }) });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        await page.connect();
        await binding.idle();
        other = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        await until('the song', () => arrangement()?.tracks.length === 1);
        useHistoryStore.getState().clear();
    }, 90_000);

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        other?.close();
        page?.close();
        binding?.detach();
        engine?.kill();
        await wait(200);
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('puts a WAV file dropped on a track into the song as a source and a clip, one step of undo', async () => {
        // A second of a constant 0.5, mono: a 16-bit WAV would be read as it is; this is a float one.
        const bytes = writeWav([new Float32Array(RATE).fill(0.5)], RATE);
        hash = await sha256Hex(bytes);
        const file = new File([bytes.slice().buffer], 'Pad Loop.wav', { type: 'audio/wav' });
        const made = await dropSoundOnTrack('drums', 960, { file });
        expect(made).toMatchObject({ endTick: 2880 });
        // Kept beside the patch, by its bytes.
        expect(existsSync(join(`${patchFile}.blobs`, hash))).toBe(true);
        const [id, node] = await until('the clip in the file', () => clipNode());
        const source = songFile()!.nodes.get(`src_3aaudio_3a${hash}`)!;
        expect(source.kind).toBe('audio');
        expect(Object.fromEntries(source.sets)).toMatchObject({ name: '"Pad Loop"', sound: `blob:${hash}:Pad-Loop.wav`, frames: '48000', rate: '48000', channels: '1' });
        expect(source.sets.get('peaks')).toBe(`"${'80'.repeat(256)}"`);
        expect(Object.fromEntries(node.sets)).toMatchObject({ track: '"drums"', source: `"src_3aaudio_3a${hash}"`, at: '960', len: '1920' });
        expect(clip()).toMatchObject({ id, startTick: 960, lengthTick: 1920 });
        expect(useHistoryStore.getState().cursor).toBe(1);
        // Undone: the clip and the source go; redone, both come back.
        useArrangementStore.getState().undo();
        await until('the clip gone', () => !clipNode() && !songFile()!.nodes.has(`src_3aaudio_3a${hash}`));
        useArrangementStore.getState().redo();
        await until('the clip back', () => clipNode());
    });

    it('writes a clip\'s gain and fades into the song, and undo takes them out', async () => {
        const id = clip()!.id!;
        useArrangementStore.getState().apply({ kind: 'setClipGain', clipId: id, gain: 0.5 });
        useArrangementStore.getState().apply({ kind: 'setClipFades', clipId: id, fadeIn: { lengthTick: 240, shape: 'slow' }, fadeOut: { lengthTick: 480 } });
        const node = await until('the gain and fades in the file', () => {
            const n = clipNode()?.[1];
            return n?.sets.get('fade_out') === '480' ? n : undefined;
        });
        expect(Object.fromEntries(node.sets)).toMatchObject({ gain: '0.5', fade_in: '240', fade_in_curve: '"slow"', fade_out: '480' });
        expect(node.sets.has('fade_out_curve')).toBe(false);
        useArrangementStore.getState().undo();
        await until('the fades gone', () => !clipNode()?.[1].sets.has('fade_in'));
        expect(clipNode()![1].sets.get('gain')).toBe('0.5');
        useArrangementStore.getState().redo();
        await until('the fades back', () => clipNode()?.[1].sets.get('fade_in') === '240');
    });

    it('takes in a fade another client sets, without an undo step of its own', async () => {
        const [id] = clipNode()!;
        const cursor = useHistoryStore.getState().cursor;
        const answer = await other.request(`song set ${id}.fade_out_curve "symmetric"`);
        expect(answer.ok).toBe(true);
        await until('the curve in the arrangement', () => clip()?.fadeOut?.shape === 'symmetric');
        expect(useHistoryStore.getState().cursor).toBe(cursor);
        // A curve the song does not know is refused, and nothing changes.
        const refused = await other.request(`song set ${id}.fade_in_curve "wobbly"`);
        expect(refused.ok).toBe(false);
        expect(refused.reasons.join(' ')).toContain('a fade\'s curve is one of');
    });

    it('renders the clip at its gain, through its fades, on its frames', () => {
        // The clip: from beat 1 (24,000 frames) for two beats, gain 0.5 of a 0.5 sound;
        // fading in over a quarter beat on x², out over half a beat on half a cosine.
        // The served patch holds its transport for play: the render plays a copy that does not, with the same song and sounds.
        const copy = join(dir, 'render.oj');
        writeFileSync(copy, readFileSync(patchFile, 'utf8').replace('autoplay=0', 'autoplay=1'));
        cpSync(`${patchFile}.song`, `${copy}.song`);
        cpSync(`${patchFile}.blobs`, `${copy}.blobs`, { recursive: true });
        const out = join(dir, 'render.wav');
        const done = spawnSync(OJ!, ['render', copy, '--seconds', '2', '--out', out], { cwd: dir, env: engineEnv({ OJ_STORE: '' }), encoding: 'utf8' });
        expect(done.status, done.stderr).toBe(0);
        const wav = readWav(new Uint8Array(readFileSync(out)));
        if (typeof wav === 'string') throw new Error(wav);
        const at = (frame: number) => wav.at(frame);
        const full = 0.25;
        expect(at(23_999)).toBe(0);
        expect(at(24_000)).toBe(0);
        expect(at(24_000 + 3_000)).toBeCloseTo(full * 0.25, 5);
        expect(at(36_000)).toBeCloseTo(full, 6);
        // The fade out: its middle half way down, its last frame silent.
        const x = (71_999 - 60_000) / 12_000;
        expect(at(60_000)).toBeCloseTo(full * (0.5 - 0.5 * Math.cos(x * Math.PI)), 5);
        expect(at(71_999)).toBe(0);
        expect(at(72_000)).toBe(0);
    });
});
