/** What a sound file says of itself (`soundFiles.ts`), from files as other programs write them. */

import { expect, it } from 'vitest';
import { readDetails } from '../soundFiles';

const text = (words: string) => [...words].map((c) => c.charCodeAt(0));
const utf8 = (words: string) => [...new TextEncoder().encode(words)];
const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => be32(n).reverse();
const zeros = (n: number) => new Array<number>(n).fill(0);
const synchsafe = (n: number) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];

/** Read a file, and how much of it was looked at. */
async function read(bytes: readonly number[], size = bytes.length) {
    const file = Uint8Array.from(bytes);
    let looked = 0;
    const details = await readDetails(async (from, to) => {
        looked += Math.min(to, file.length) - Math.min(from, file.length);
        return file.slice(from, to);
    }, size);
    return { details, looked };
}

const id3Frame = (id: string, body: number[]) => [...text(id), ...be32(body.length), 0, 0, ...body];
const id3 = (...frames: number[][]) => [...text('ID3'), 3, 0, 0, ...synchsafe(frames.flat().length), ...frames.flat()];
/** One frame of an MP3 at 128 kbps and 44.1 kHz, stereo. */
const MP3 = [0xff, 0xfb, 0x90, 0x00];

it('reads the tag of an MP3 past its picture, and counts its frames', async () => {
    const tag = id3(
        id3Frame('APIC', zeros(100_000)),
        id3Frame('TIT2', [1, 0xff, 0xfe, ...[...'Nacht'].flatMap((c) => [c.charCodeAt(0), 0])]),
        id3Frame('TPE1', [0, 0x42, 0x6a, 0xf6, 0x72, 0x6b]),
        id3Frame('TBPM', [3, ...text('124,5')]),
    );
    const { details, looked } = await read([...tag, ...MP3, ...zeros(32), ...text('Xing'), ...be32(1), ...be32(10_000), ...zeros(900_000)]);
    expect(details).toMatchObject({ title: 'Nacht', artist: 'Björk', bpm: 124.5 });
    expect(details.seconds).toBeCloseTo((10_000 * 1152) / 44_100, 3);
    // The picture and the song itself are never read.
    expect(looked).toBeLessThan(120_000);
    // One that says no count is as long as its size at that rate.
    expect((await read([...MP3, ...zeros(4000)], 160_000)).details.seconds).toBeCloseTo(10, 3);
});

it('reads a WAV: its length, its loop tempo and what its list says', async () => {
    const chunk = (id: string, body: number[]) => [...text(id), ...le32(body.length), ...body, ...(body.length & 1 ? [0] : [])];
    const fmt = chunk('fmt ', [1, 0, 2, 0, ...le32(48_000), ...le32(192_000), 4, 0, 16, 0]);
    const tempo = [...new Uint8Array(Float32Array.of(126).buffer)];
    const wav = (kind: number) => [...text('RIFF'), ...le32(0), ...text('WAVE'), ...fmt, ...chunk('acid', [...le32(kind), ...zeros(16), ...tempo]),
        ...chunk('data', zeros(19_200)), ...chunk('LIST', [...text('INFO'), ...chunk('INAM', text('Tops 3\0')), ...chunk('IART', text('Me'))])];
    expect((await read(wav(0))).details).toEqual({ seconds: 0.1, bpm: 126, title: 'Tops 3', artist: 'Me' });
    // A hit writes a tempo there too.
    expect((await read(wav(1))).details.bpm).toBeUndefined();
});

it('reads an AIFF', async () => {
    const comm = [0, 1, ...be32(88_200), 0, 24, 0x40, 0x0e, 0xac, 0x44, ...zeros(6)];
    expect((await read([...text('FORM'), ...be32(0), ...text('AIFF'), ...text('COMM'), ...be32(18), ...comm, ...text('NAME'), ...be32(4), ...text('Rain')])).details).toEqual({ seconds: 2, title: 'Rain' });
});

const comments = (...words: string[]) => [...le32(3), ...text('ref'), ...le32(words.length), ...words.flatMap((one) => [...le32(utf8(one).length), ...utf8(one)])];

it('reads a FLAC', async () => {
    const info = [...zeros(10), 0x0b, 0xb8, 0x03, 0x70, ...be32(48_000 * 65), ...zeros(16)];
    const said = comments('TITLE=Überall', 'artist=Someone', 'BPM=128');
    const { details } = await read([...text('fLaC'), 0, 0, 0, info.length, ...info, 0x84, 0, 0, said.length, ...said, ...zeros(500)]);
    expect(details).toEqual({ seconds: 65, title: 'Überall', artist: 'Someone', bpm: 128 });
});

it('reads an Ogg: its words at the head, its length in the last page', async () => {
    const page = (granule: number, ...packets: number[][]) => {
        const sizes = packets.flatMap((packet) => [...new Array<number>(Math.floor(packet.length / 255)).fill(255), packet.length % 255]);
        return [...text('OggS'), 0, 0, ...le32(granule), ...zeros(4 + 12), sizes.length, ...sizes, ...packets.flat()];
    };
    const vorbis = page(0, [1, ...text('vorbis'), ...zeros(5), ...le32(44_100), ...zeros(14)]);
    const said = [3, ...text('vorbis'), ...comments(`TITLE=${'long '.repeat(80)}`, 'ARTIST=B')];
    const { details } = await read([...vorbis, ...page(0, said), ...page(44_100 * 3, zeros(300))]);
    expect(details).toEqual({ seconds: 3, title: 'long '.repeat(80).trim(), artist: 'B' });
    expect((await read([...page(0, [...text('OpusHead'), ...zeros(11)]), ...page(0, [...text('OpusTags'), ...comments('TITLE=O')]), ...page(96_000, [1])])).details).toEqual({ seconds: 2, title: 'O' });
});

it('reads an M4A whose words come after the sound', async () => {
    const atom = (id: string, ...body: number[][]) => [...be32(8 + body.flat().length), ...text(id), ...body.flat()];
    const data = (kind: number, body: number[]) => atom('data', be32(kind), be32(0), body);
    const moov = atom('moov', atom('mvhd', zeros(12), be32(1000), be32(215_000), zeros(80)),
        atom('udta', atom('meta', zeros(4), atom('hdlr', zeros(25)), atom('ilst', atom('©nam', data(1, utf8('Später'))), atom('©ART', data(1, text('X'))), atom('tmpo', data(21, [0, 122]))))));
    const { details, looked } = await read([...atom('ftyp', text('M4A ')), ...atom('mdat', zeros(200_000)), ...moov]);
    expect(details).toEqual({ seconds: 215, title: 'Später', artist: 'X', bpm: 122 });
    expect(looked).toBeLessThan(70_000);
});

it('answers with nothing for what is no sound, and with what it understood of a broken one', async () => {
    expect((await read(zeros(3000))).details).toEqual({});
    expect((await read([])).details).toEqual({});
    expect((await read([...id3(id3Frame('TIT2', [0, ...text('Cut')]), id3Frame('TPE1', [0, ...text('Off')])).slice(0, 26)], 5000)).details).toEqual({ title: 'Cut' });
});
