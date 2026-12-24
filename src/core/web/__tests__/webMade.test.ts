/**
 * Sound the engine hands over in pieces, put together on the main thread: the
 * file is the one `oj` makes of the same samples, and sounds come out whole,
 * in the order they ended.
 */

import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../../coreLive';
import { readWav } from '../../coreSamples';
import { BlobDesk } from '../webBlobs';
import { MadeSounds, type MadeSound } from '../webMade';
import { memory } from './memoryStorage';

/** A piece as `core/oj-web/src/pieces.rs` gives it. */
function piece(head: string, samples: number[] = []): Uint8Array {
    const line = new TextEncoder().encode(`${head}\n`);
    const bytes = new Uint8Array(line.length + samples.length * 4);
    bytes.set(line);
    samples.forEach((sample, i) => new DataView(bytes.buffer).setFloat32(line.length + i * 4, sample, true));
    return bytes;
}

function joiner() {
    const whole: MadeSound[] = [];
    const made = new MadeSounds(async (sound) => void whole.push(sound));
    return { whole, made, settled: () => new Promise((resolve) => setTimeout(resolve, 5)) };
}

describe('MadeSounds', () => {
    it('makes one file of the pieces of a sound, every sample as it came', async () => {
        const { whole, made, settled } = joiner();
        made.take(piece('band/rec 1 2 48000 more', [0.25, -0.25, 0.5, -0.5]));
        made.take(piece('band/rec 1 2 48000 more', [0.1, 2]));
        await settled();
        expect(whole).toEqual([]);
        made.take(piece('band/rec 1 2 48000 end'));
        await settled();
        expect(whole).toHaveLength(1);
        expect(whole[0]!.node).toBe('band/rec');
        expect(whole[0]!.seconds).toBe(3 / 48000);
        const wav = readWav(whole[0]!.bytes);
        if (typeof wav === 'string') throw new Error(wav);
        expect(wav.rate).toBe(48000);
        expect(wav.channels).toBe(2);
        expect([0, 1, 2].map((frame) => wav.at(frame))).toEqual([0.25, 0.5, Math.fround(0.1)]);
    });

    it('makes the bytes `oj` makes: the head of `oj_render::wav::bytes`', async () => {
        const { whole, made, settled } = joiner();
        made.take(piece('rec 1 1 8000 end', [1]));
        await settled();
        const words = [...'RIFF', 40, 0, 0, 0, ...'WAVEfmt ', 16, 0, 0, 0, 3, 0, 1, 0, 0x40, 0x1f, 0, 0, 0, 0x7d, 0, 0, 4, 0, 32, 0, ...'data', 4, 0, 0, 0, 0, 0, 0x80, 0x3f];
        expect([...whole[0]!.bytes]).toEqual(words.map((word) => (typeof word === 'string' ? word.charCodeAt(0) : word)));
    });

    it('says how many beats a layer has, in the bytes of `oj_render::wav::with_beats`, and reads them again', async () => {
        const { whole, made, settled } = joiner();
        const second = Array.from({ length: 8000 }, () => 1);
        made.take(piece('loop held1 1 8000 end 3 2', second));
        made.take(piece('loop held2 1 8000 end 1 0', second));
        made.take(piece('loop held3 1 8000 end 1 1.5', second));
        await settled();
        const [two, none, half] = whole.map(({ bytes }) => bytes);
        expect(whole.map(({ held }) => held)).toEqual([3, 1, 1]);
        const words = [...'acid', 24, 0, 0, 0, 4, 0, 0, 0, 60, 0, 0, 0x80, 0, 0, 0, 0, 2, 0, 0, 0, 4, 0, 4, 0, 0, 0, 0xf0, 0x42];
        expect([...two!.subarray(32044)]).toEqual(words.map((word) => (typeof word === 'string' ? word.charCodeAt(0) : word)));
        expect(new DataView(two!.buffer).getUint32(4, true)).toBe(two!.length - 8);
        expect(none).toHaveLength(32044);
        expect([two, none, half].map((bytes) => readWav(bytes!)).map((wav) => (typeof wav === 'string' ? wav : [wav.frames, wav.beats]))).toEqual([[8000, 2], [8000, undefined], [8000, 1.5]]);
    });

    it('keeps two recorders apart, lets go of one whose node went, and hands on in the order they ended', async () => {
        const { whole, made, settled } = joiner();
        made.take(piece('a 1 1 8000 more', [1]));
        made.take(piece('b 2 1 8000 more', [2]));
        made.take(piece('c 3 1 8000 more', [3]));
        made.take(piece('c 3 1 8000 gone'));
        made.take(piece('b 2 1 8000 end', [2]));
        made.take(piece('a 1 1 8000 end', [1]));
        await settled();
        expect(whole.map((sound) => [sound.node, sound.bytes.length])).toEqual([['b', 52], ['a', 52]]);
    });

    it('knows of a stretch a speaker played where it ended, and whether a press asked for it', async () => {
        const { whole, made, settled } = joiner();
        made.take(piece('out 1 2 48000 end 2-bars 96000', [1, 1]));
        made.take(piece('out 2 2 48000 end phrase 97000 0', [1, 1]));
        await settled();
        expect(whole.map(({ past }) => past)).toEqual([{ name: '2-bars', number: 1, until: 96_000 }, { name: 'phrase', number: 2, until: 97_000, keep: 0 }]);
    });
});

describe('a sound the patch made, in the project', () => {
    it('is kept under its hash and in the library, so it is there when the project opens again', async () => {
        const world = memory();
        const meta = await world.storage.create('A');
        const first = new BlobDesk(world.storage, meta.id, true);
        await first.open();
        const bytes = new Uint8Array([1, 2, 3]);
        const hash = await first.make(bytes);
        expect(hash).toBe(await sha256Hex(bytes));
        // Nothing names it: it stays all the same.
        const again = new BlobDesk(world.storage, meta.id, true);
        await again.open();
        expect(await again.collect([''])).toEqual([]);
        expect(await again.bytes(hash)).toEqual(bytes);
    });

    it('is held in memory where the page keeps no files', async () => {
        const desk = new BlobDesk(null, null, false);
        const hash = await desk.make(new Uint8Array([4]));
        expect(await desk.bytes(hash)).toEqual(new Uint8Array([4]));
        expect((await desk.answer('blobs', { patch: '', lacking: [] }))!.text).toContain(`stored ${hash} 1 here`);
    });
});
