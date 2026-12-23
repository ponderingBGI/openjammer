/**
 * A song exported as sound by a real engine (`render song ...`), as File ▸
 * Export and the agent's `export_song` ask for it: a short song as 16-bit WAV
 * and as FLAC, their headers and length, the bytes a page fetches being the
 * file the engine kept beside the patch, a note for an `audio.in` that heard
 * silence, and a second page refused while a render runs, then the render
 * cancelled.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it,
 * and fails under `OJ_REQUIRED=1` (`ojBinary.ts`).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CoreSession } from '../CoreSession';
import { cancelRender, fetchRender, renderSong, type RenderOutcome } from '../coreRender';
import { exportForAgentOnCore, renderAskOf } from '../../components/Export/coreSongExport';
import { NodeSocket } from './nodeSocket';
import { attachCoreGraph } from '../coreGraph';
import { _resetCoreModeForTests } from '../coreSwitch';
import { useArrangementStore } from '../../store/arrangementStore';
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
        await wait(25);
    }
}

/** A patch at 120 BPM with one track, and a song whose clip ends on beat 4: two seconds. */
const PATCH = [
    'node t ctl.transport bpm=120',
    'node bass timeline.track',
    'node synth audio.poly attack=0.001 release=0.001',
    'node out audio.out',
    'node mic audio.in',
    'wire bass.notes -> synth.notes',
    'wire synth.audio -> out.audio',
];
const SONG = [
    'node song song name="Test" ppq=960',
    'node bass track name="Bass"',
    'node m0 midi len=3840',
    'node m0.n0 note of="m0" at=0 len=480 key=57',
    'node m0.n3 note of="m0" at=2880 len=960 key=67',
    'node c0 clip track="bass" source="m0" at=960 start=960 len=2880',
];

const text = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

describe.skipIf(SKIP)('a song exported by a served engine', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    let other: CoreSession;

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-export-'));
        patchFile = join(dir, 'song.oj');
        writeFileSync(patchFile, `${PATCH.join('\n')}\n`);
        writeFileSync(`${patchFile}.song`, `${SONG.join('\n')}\n`);
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null'], { cwd: dir, stdio: 'ignore' });
        const door = await until('the door', () => {
            const said = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return said.includes(' ') ? said : undefined;
        });
        const [url, word] = door.split(/\s+/) as [string, string];
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        other = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        await session.connect();
        await other.connect();
    }, 90_000);

    afterAll(async () => {
        if (session?.status === 'live') await session.request('stop');
        session?.close();
        other?.close();
        engine?.kill();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('writes 16-bit WAV beside the patch, the length of the song and its tail, and gives a page the same bytes', async () => {
        const progress: number[] = [];
        const notes: string[] = [];
        const outcome = await renderSong(session, renderAskOf({ sampleRate: 48_000, bitDepth: '16', format: 'wav', tail: { mode: 'fixed', seconds: 0.5 } }, 'Test song'), {
            onProgress: (fraction) => progress.push(fraction),
            onNote: (note) => notes.push(note),
        });
        expect(outcome.status, JSON.stringify(outcome)).toBe('rendered');
        const { rendered } = outcome as Extract<RenderOutcome, { status: 'rendered' }>;
        expect(rendered).toMatchObject({ name: 'Test_song.wav', format: 'wav', bits: '16', rate: 48_000, frames: 120_000, seconds: 2.5, main: 2, clipped: 0 });
        expect(rendered.peakDb).toBeLessThan(0);
        // An audio.in hears silence in a render, and the engine says so.
        expect(notes.join(' ')).toMatch(/audio\.in|silence/);
        // The file lies in the patch's folder of stored bytes, named by its hash.
        expect(dirname(rendered.path)).toBe(`${patchFile}.blobs`);
        const file = new Uint8Array(readFileSync(rendered.path));
        expect(file.length).toBe(rendered.bytes);
        expect(text(file, 0, 4)).toBe('RIFF');
        expect(text(file, 8, 4)).toBe('WAVE');
        const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
        expect(view.getUint16(20, true)).toBe(1); // whole numbers
        expect(view.getUint16(22, true)).toBe(rendered.channels);
        expect(view.getUint32(24, true)).toBe(48_000);
        expect(view.getUint16(34, true)).toBe(16);
        expect(text(file, 36, 4)).toBe('data');
        expect(view.getUint32(40, true)).toBe(120_000 * rendered.channels * 2);
        // What a page downloads is that file.
        const fetched = await fetchRender(session, rendered);
        expect(fetched).toEqual(file);
    }, 120_000);

    it('writes FLAC, and the agent\'s export_song leaves it beside the patch', async () => {
        const data = await exportForAgentOnCore({ session }, { sampleRate: 44_100, bitDepth: '24', format: 'flac', tail: { mode: 'auto' } }, 'Test song');
        expect(data).toMatchObject({ sampleRate: 44_100, clippedSampleCount: 0 });
        expect(dirname(data.path)).toBe(`${patchFile}.blobs`);
        expect(data.constant).toMatch(/^blob:[0-9a-f]{64}:Test_song\.flac$/);
        // Two seconds of song, then a tail until a quarter second of quiet, at most 30 s.
        expect(data.frames).toBeGreaterThan(2 * 44_100 + 0.25 * 44_100);
        expect(data.frames).toBeLessThan(2 * 44_100 + 30 * 44_100);
        const file = readFileSync(data.path);
        expect(file.subarray(0, 4).toString('latin1')).toBe('fLaC');
        // STREAMINFO: rate (20 bits), channels - 1 (3 bits), bits - 1 (5 bits), total samples (36 bits).
        const info = file.subarray(8, 8 + 34);
        const rate = (info[10]! << 12) | (info[11]! << 4) | (info[12]! >> 4);
        const channels = ((info[12]! >> 1) & 0x7) + 1;
        const bits = (((info[12]! & 1) << 4) | (info[13]! >> 4)) + 1;
        const samples = (info[13]! & 0xf) * 2 ** 32 + ((info[14]! << 24) >>> 0) + (info[15]! << 16) + (info[16]! << 8) + info[17]!;
        expect(rate).toBe(44_100);
        expect(channels).toBe(data.channels);
        expect(bits).toBe(24);
        expect(samples).toBe(data.frames);
    }, 120_000);

    it('refuses a second page while a render runs, says the engine\'s reason, and is cancelled', async () => {
        let started = 0;
        const long = renderSong(session, { length: 600, bits: '16' }, { onStarted: (id) => { started = id; } });
        await until('the render to start', () => started > 0);
        const refused = await renderSong(other, { length: 'song' });
        expect(refused.status).toBe('refused');
        expect((refused as Extract<RenderOutcome, { status: 'refused' }>).reasons.join(' ')).toContain(`render ${started} is under way`);
        expect((await cancelRender(session)).ok).toBe(true);
        expect(await long).toMatchObject({ status: 'cancelled' });
    }, 120_000);
    it('waits for the song edits on their way, so an export right after an edit renders the edited song', async () => {
        _resetCoreModeForTests(true);
        // The page's binding on the second page: its song binding sends the arrangement's edits one at a time.
        const binding = attachCoreGraph(other);
        try {
            await binding.idle();
            await until('the song in the arrangement', () => useArrangementStore.getState().arrangement?.tracks.some((t) => t.clips.some((c) => c.id === 'c0')));
            // The clip moves a bar later, and the export is asked for at once, while the move is still queued.
            useArrangementStore.getState().apply({ kind: 'moveClip', clipId: 'c0', startTick: 960 + 3840 });
            const data = await exportForAgentOnCore({ session: other, idle: () => binding.idle() }, { sampleRate: 48_000, bitDepth: '16', format: 'wav', tail: { mode: 'fixed', seconds: 0 } }, 'Moved');
            // The song now ends on beat 8: four seconds, not the two before the move.
            expect(data.frames).toBe(4 * 48_000);
            const song = readFileSync(`${patchFile}.song`, 'utf8');
            expect(song).toMatch(/node c0 clip .*at=4800|set c0\.at 4800/);
        } finally {
            binding.detach();
            useArrangementStore.getState().setArrangement(null);
            _resetCoreModeForTests(undefined);
        }
    }, 120_000);
});
