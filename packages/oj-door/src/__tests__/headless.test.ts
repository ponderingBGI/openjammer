import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreSession } from '../../../../src/core/CoreSession';
import { FakeEngine } from '../../../../src/core/__tests__/fakeEngine';
import shipped from '../../../../src/core/__tests__/fixtures/kinds';
import { parseGlobalFlags } from '../cli';
import { HeadlessPages } from '../headless';
import { ensurePatchFile } from '../ojProcess';
import { decodeWav } from '../wav';

/** Build a valid RIFF/WAVE buffer for testing 16-bit, 24-bit, and 32-bit float decoding. */
function encodeTestWav(channels: readonly Float32Array[], rate: number, format: 'pcm16' | 'pcm24' | 'f32'): Uint8Array {
    const ch = channels.length;
    const frames = channels[0]!.length;
    const bps = format === 'pcm16' ? 16 : format === 'pcm24' ? 24 : 32;
    const bytesPerSample = bps >> 3;
    const dataSize = frames * ch * bytesPerSample;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);
    const u8 = new Uint8Array(buf);
    const putStr = (at: number, s: string) => {
        for (let i = 0; i < s.length; i++) u8[at + i] = s.charCodeAt(i);
    };
    putStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    putStr(8, 'WAVE');
    putStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, format === 'f32' ? 3 : 1, true);
    view.setUint16(22, ch, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * ch * bytesPerSample, true);
    view.setUint16(32, ch * bytesPerSample, true);
    view.setUint16(34, bps, true);
    putStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let at = 44;
    for (let f = 0; f < frames; f++) {
        for (let c = 0; c < ch; c++) {
            const s = Math.max(-1, Math.min(1, channels[c]![f]!));
            if (format === 'f32') {
                view.setFloat32(at, s, true);
                at += 4;
            } else if (format === 'pcm16') {
                view.setInt16(at, Math.round(s * 32767), true);
                at += 2;
            } else {
                const v = Math.round(s * 8388607);
                u8[at] = v & 0xff;
                u8[at + 1] = (v >> 8) & 0xff;
                u8[at + 2] = (v >> 16) & 0xff;
                at += 3;
            }
        }
    }
    return u8;
}

describe('headless WAV decoder', () => {
    it('decodes PCM 16-bit, PCM 24-bit, and IEEE Float 32-bit stereo WAVs accurately', () => {
        const left = Float32Array.of(0, 0.5, -0.5, 0.25, -0.75);
        const right = Float32Array.of(0.1, -0.2, 0.3, -0.4, 0.5);

        for (const fmt of ['pcm16', 'pcm24', 'f32'] as const) {
            const decoded = decodeWav(encodeTestWav([left, right], 48_000, fmt));
            expect(decoded.rate).toBe(48_000);
            expect(decoded.channels).toHaveLength(2);
            for (let i = 0; i < left.length; i++) {
                expect(decoded.channels[0]![i]).toBeCloseTo(left[i]!, fmt === 'pcm16' ? 3 : 5);
                expect(decoded.channels[1]![i]).toBeCloseTo(right[i]!, fmt === 'pcm16' ? 3 : 5);
            }
        }
    });

    it('rejects malformed WAV buffers cleanly', () => {
        expect(() => decodeWav(new Uint8Array(10))).toThrow(/too short/i);
        expect(() => decodeWav(new Uint8Array(64))).toThrow(/RIFF\/WAVE/i);
    });
});

describe('CLI global flags and patch initialization', () => {
    const dirs: string[] = [];
    afterEach(() => {
        while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
    });

    it('parses --patch, --oj, --kinds before tool commands', () => {
        const prev = process.env.OPENJAMMER_PATCH;
        delete process.env.OPENJAMMER_PATCH;
        try {
            const parsed = parseGlobalFlags(['--patch', 'song.oj', '--oj=/usr/local/bin/oj', '--kinds', './k', 'look', 'patch']);
            expect(parsed).toEqual({
                patch: 'song.oj',
                ojBin: '/usr/local/bin/oj',
                kindsDirs: ['./k'],
                words: ['look', 'patch'],
            });
            expect(parseGlobalFlags(['--patch'])).toContain('--patch needs a path');
        } finally {
            if (prev !== undefined) process.env.OPENJAMMER_PATCH = prev;
        }
    });

    it('creates a valid starter .oj patch when the file does not exist', () => {
        const dir = mkdtempSync(join(tmpdir(), 'oj-headless-init-'));
        dirs.push(dir);
        const target = join(dir, 'nested', 'song.oj');
        const created = ensurePatchFile(target);
        expect(existsSync(created)).toBe(true);
        const text = readFileSync(created, 'utf8');
        expect(text).toContain('node clock ctl.transport');
        expect(text).toContain('node out audio.out');
    });
});

describe('HeadlessPages on CoreSession', () => {
    it('authors a multi-instrument song with chords, drums, melody, look, and undo headlessly', async () => {
        const engine = new FakeEngine(['node clock ctl.transport bpm=120 autoplay=0', 'node out audio.out']);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const headless = new HeadlessPages('/tmp/fake-song.oj', {
            engine: {
                patchPath: '/tmp/fake-song.oj',
                session,
                owned: false,
                close: async () => session.close(),
            },
        });

        try {
            const opened = await headless.call('open', {});
            expect(opened.ok).toBe(true);
            expect(opened.text).toContain('Headless Openjammer is open');

            const edited = await headless.call('edit', {
                lines: [
                    'tempo 110',
                    'key D minor',
                    'section 1 4 Verse',
                    'node keys audio.poly',
                    'wire keys.audio -> out.audio',
                    'track pad -> keys',
                    'chords pad 1 | Dm9 | Bbmaj7 | F/A C7 | A7',
                    'set pad.gain -4',
                ].join('\n'),
            });
            expect(edited.ok, edited.text).toBe(true);
            expect(edited.text).toContain('Done.');
            expect(edited.text).toContain('pad in bars 1 to 4');

            const songView = await headless.call('look', { what: 'song' });
            expect(songView.ok).toBe(true);
            expect(songView.text).toContain('tempo 110');
            expect(songView.text).toContain('key D minor');
            expect(songView.text).toContain('section 1 4 Verse');
            expect(songView.text).toContain('track pad -> keys');
            expect(songView.text).toContain('set pad.gain -4');

            const nodeView = await headless.call('look', { what: 'node', of: 'keys' });
            expect(nodeView.ok).toBe(true);
            expect(nodeView.text).toContain('node keys audio.poly');

            const helpView = await headless.call('look', { what: 'lines', of: 'chords' });
            expect(helpView.ok).toBe(true);
            expect(helpView.text).toContain('chords');

            // Undo reverts both the song and the patch cleanly.
            const undone = await headless.call('edit', { lines: 'undo' });
            expect(undone.ok, undone.text).toBe(true);
            expect(undone.text).toBe('Undone.');

            const afterUndo = await headless.call('look', { what: 'song' });
            expect(afterUndo.text).toContain('no music on the timeline');
        } finally {
            await headless.close();
        }
    });
});

const REAL_OJ = process.env.OJ_BIN && existsSync(process.env.OJ_BIN) ? process.env.OJ_BIN : undefined;

describe.skipIf(!REAL_OJ)('HeadlessPages end-to-end on real oj engine', () => {
    it('authors, listens to (non-silent LUFS), exports WAV, and undoes a multi-instrument song headlessly', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'oj-headless-e2e-'));
        const patchFile = join(dir, 'cloud-song.oj');
        const headless = new HeadlessPages(patchFile, { ojBin: REAL_OJ });
        try {
            const editRes = await headless.call('edit', {
                lines: [
                    'tempo 120',
                    'key D minor',
                    'section 1 2 Verse',
                    'section 3 4 Chorus',
                    'node keys audio.poly',
                    'node lead audio.pluck',
                    'wire keys.audio -> out.audio',
                    'wire lead.audio -> out.audio',
                    'track pad -> keys',
                    'track mel -> lead',
                    'chords pad 1 x2 | Dm9 | A7',
                    'notes mel 3 D5:1 F5:1 A5:2 | G5:2 E5:2',
                ].join('\n'),
            });
            expect(editRes.ok, editRes.text).toBe(true);

            const heard = await headless.call('listen', {});
            expect(heard.ok, heard.text).toBe(true);
            expect(heard.text).toContain('LUFS');
            expect(heard.text).not.toContain('silent');

            const each = await headless.call('listen', { each: true });
            expect(each.ok, each.text).toBe(true);
            expect(each.text).toContain('Pad (audio.poly)');
            expect(each.text).toContain('Mel (audio.pluck)');
            expect(each.text).not.toContain('silent');

            const exported = await headless.call('export_song', { format: 'wav', bits: '24' });
            expect(exported.ok, exported.text).toBe(true);
            const wavPath = join(dir, 'cloud-song.wav');
            expect(existsSync(wavPath)).toBe(true);
            const decoded = decodeWav(readFileSync(wavPath));
            expect(decoded.rate).toBe(48_000);
            expect(decoded.channels[0]!.length).toBeGreaterThan(48_000 * 4);

            const undone = await headless.call('edit', { lines: 'undo' });
            expect(undone.ok, undone.text).toBe(true);
        } finally {
            await headless.close();
            rmSync(dir, { recursive: true, force: true });
        }
    }, 60_000);
});
