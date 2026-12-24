import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CoreGraphBinding } from '../coreGraph';
import { parseMissingLine, sha256Hex } from '../coreLive';
import { refreshMissing, useCoreLive } from '../coreLiveStore';
import type { CoreSession } from '../CoreSession';
import { loadSample, readWav, shapeOf, writeWav, type SampleLoad } from '../coreSamples';
import { docFromLines } from '../protocol';

describe('samples for audio.sample', () => {
    it('reads the shipped kick, and a float WAV it writes, as the kind does', () => {
        const kick = readFileSync(join(process.cwd(), 'core/examples/kick.oj.blobs/e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c'));
        const wav = readWav(new Uint8Array(kick));
        expect(typeof wav).toBe('object');
        if (typeof wav === 'string') return;
        expect(wav.frames).toBeGreaterThan(1000);
        const shape = shapeOf(wav);
        expect(shape.peaks).toHaveLength(64);
        expect(Math.max(...shape.peaks)).toBeGreaterThan(0.1);

        const left = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 10) * 0.5);
        const back = readWav(writeWav([left, left], 48_000));
        expect(back).toMatchObject({ channels: 2, rate: 48_000, frames: 480, format: 3 });
        expect(typeof back !== 'string' && back.at(15)).toBeCloseTo(left[15]!, 6);
    });

    it('says why a file is not one it plays', () => {
        expect(readWav(new TextEncoder().encode('ID3 not a wav'))).toBe('not a WAV file');
        // A WAV cut short in its format chunk: said, not thrown.
        const cut = Uint8Array.from('524946461000000057415645666d742010000000'.match(/../g)!.map((pair) => parseInt(pair, 16)));
        expect(readWav(cut)).toBe('a WAV with no sound in it');
        const eight = writeWav([new Float32Array(4)], 8000);
        new DataView(eight.buffer).setUint16(20, 1, true);
        new DataView(eight.buffer).setUint16(34, 8, true);
        expect(readWav(eight)).toMatch(/8-bit samples/);
    });
});

describe('loading a sample', () => {
    it('refuses, and keeps what is shown missing, when the blob check goes unanswered', async () => {
        const other = parseMissingLine(`blob:${'f'.repeat(64)}:other.wav`)!;
        const kept = new Map([[other.hash, other]]);
        useCoreLive.setState({ missing: kept });
        const sendBlob = vi.fn();
        const binding = {
            session: { patch: docFromLines(['node s audio.sample']), missingBlobs: vi.fn(async () => null), sendBlob },
            setInput: vi.fn(async () => true),
        } as unknown as CoreGraphBinding;
        const left = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 10) * 0.5);
        const file = new File([writeWav([left], 48_000).buffer as ArrayBuffer], 'tone.wav');
        const said: SampleLoad[] = [];
        await loadSample(binding, 's', file, (load) => said.push(load));
        expect(said.map((load) => load.stage)).not.toContain('done');
        expect(said.at(-1)).toMatchObject({ stage: 'refused', reason: expect.stringMatching(/load tone\.wav again/) });
        expect(sendBlob).not.toHaveBeenCalled();
        expect(useCoreLive.getState().missing).toBe(kept);
    });

    it.each([[true, 0], [false, 1]])('calls a file missing only when it did not arrive (taken: %p)', async (ok, lacking) => {
        const bytes = writeWav([Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 10) * 0.5)], 48_000);
        const hash = await sha256Hex(bytes);
        const lacks = parseMissingLine(`blob:${hash}:tone.wav`)!;
        useCoreLive.setState({ missing: new Map(), sending: {} });
        let there = false;
        const session = {
            patch: docFromLines(['node s audio.sample']),
            missingBlobs: vi.fn(async () => (there ? [] : [lacks])),
            sendBlob: vi.fn(async () => {
                there = ok;
                return ok ? { ok } : { ok, reasons: ['the disk is full'] };
            }),
        } as unknown as CoreSession;
        // The engine says at once that it lacks what the input names now.
        const setInput = vi.fn(async () => refreshMissing(session));
        const shown: number[] = [];
        const off = useCoreLive.subscribe((state) => shown.push(state.missing.size));
        await loadSample({ session, setInput } as unknown as CoreGraphBinding, 's', new File([bytes.buffer as ArrayBuffer], 'tone.wav'), () => {});
        off();
        expect(setInput).toHaveBeenCalled();
        expect(shown.slice(0, -1).every((size) => size === 0)).toBe(true);
        expect(useCoreLive.getState()).toMatchObject({ sending: {} });
        expect(useCoreLive.getState().missing.size).toBe(lacking);
    });
});
