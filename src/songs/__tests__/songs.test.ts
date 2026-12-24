/** Free songs: what a licence allows, what an archive's answer holds, and what is written into a kept file. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeWav } from '../../core/coreSamples';
import { readDetails, type Bytes } from '../../core/soundFiles';
import { archive, queryOf, songsOf, thoseMeant } from '../archive';
import type { FreeSong } from '../freeSongs';
import { mayNot, readLicence } from '../licence';
import { tagSong } from '../tagSong';

const licence = (terms: string) => readLicence(`https://creativecommons.org/licenses/${terms}/`);

describe('a licence', () => {
    it('says where a song may be played and what may be made of it', () => {
        expect(['by/4.0', 'by-sa/3.0/de', 'by-nd/2.5', 'by-nc-sa/3.0', 'by-nc-nd/4.0'].map((terms) => mayNot(licence(terms)!))).toEqual([null, null, 'No remixes', 'No paid shows', 'No paid shows']);
        expect(licence('by-nc-nd/4.0')).toEqual({ name: 'CC BY-NC-ND 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/', credit: true, paid: false, change: false });
        expect(readLicence('http://creativecommons.org/publicdomain/zero/1.0/')).toMatchObject({ name: 'CC0', credit: false, paid: true, change: true });
        expect(readLicence('http://creativecommons.org/licenses/publicdomain/')?.name).toBe('Public domain');
        // The order of its terms does not matter.
        expect(licence('by-nd-nc/1.0')).toMatchObject({ paid: false, change: false });
        expect(licence('by-nc-sa/4.0/deed.de')?.url).toBe('https://creativecommons.org/licenses/by-nc-sa/4.0/');
    });

    it('is none when it is not understood', () => {
        for (const address of [undefined, '', 'All rights reserved', 'https://example.com/licenses/by/4.0/', 'https://creativecommons.org/licenses/sampling+/1.0/', 'https://creativecommons.org.example.com/licenses/by/4.0/', 'javascript:alert(1)']) {
            expect(readLicence(address)).toBeNull();
        }
    });
});

const BY = licence('by/4.0')!;
const RELEASE = {
    metadata: { creator: 'Some Label' },
    files: [
        { name: '01_-_Night_Bus.flac', format: '24bit Flac', title: 'Night Bus', artist: 'Lea', length: '301.8', size: '60000000' },
        { name: '01_-_Night_Bus.mp3', format: 'VBR MP3', original: '01_-_Night_Bus.flac', title: 'Night Bus', artist: 'Lea', length: '5:01', size: '6000000' },
        { name: '01_-_Night_Bus.ogg', format: 'Ogg Vorbis', original: '01_-_Night_Bus.flac', length: '5:01', size: '5000000' },
        { name: 'CD 2/02 last train.mp3', format: '320Kbps MP3', length: '04:00', size: '9000000' },
        { name: 'jingle.mp3', format: 'VBR MP3', length: '9', size: '90000' },
        { name: 'whole set.mp3', format: 'VBR MP3', length: '1:02:03', size: '90000000' },
        { name: 'cover.jpg', format: 'JPEG', size: '1000' },
    ],
};

describe('the archive', () => {
    it('has each song of a release once, kept in its best form and heard in its smallest', () => {
        const songs = songsOf('lab 01', BY, RELEASE);
        expect(songs).toMatchObject([
            { title: 'Night Bus', artist: 'Lea', grade: '24-bit', ending: '.flac', size: 60_000_000, file: 'https://archive.org/download/lab 01/01_-_Night_Bus.flac', hear: 'https://archive.org/download/lab 01/01_-_Night_Bus.mp3' },
            { title: 'last train', artist: 'Some Label', seconds: 240, grade: 'MP3', file: 'https://archive.org/download/lab 01/CD%202/02%20last%20train.mp3' },
        ]);
        expect(songs[0]!.seconds).toBeCloseTo(301.8);
        expect(thoseMeant(songs, 'night BUS').map(({ title }) => title)).toEqual(['Night Bus']);
        // A search for a kind of music means the whole release.
        expect(thoseMeant(songs, 'dub techno')).toHaveLength(2);
    });

    it('is asked in words alone, whatever was typed', () => {
        expect(queryOf('dub "tech) OR', true)).toBe('collection:netlabels AND mediatype:audio AND licenseurl:*creativecommons* AND NOT licenseurl:*nc* AND dub AND tech AND or');
        expect(queryOf('Röyksopp', false)).toContain('(röyksopp OR röyksopp*)');
    });

    describe('answers', () => {
        beforeEach(() => vi.stubGlobal('fetch', async (address: string) => {
            const url = new URL(address);
            const paid = url.searchParams.get('q')?.includes('NOT licenseurl') ?? false;
            if (url.pathname.startsWith('/advancedsearch')) {
                return Response.json({ response: { docs: paid ? [{ identifier: 'free', licenseurl: BY.url }, { identifier: 'odd', licenseurl: 'https://example.com' }, { identifier: 'broken', licenseurl: BY.url }] : [{ identifier: 'nc', licenseurl: 'http://creativecommons.org/licenses/by-nc/3.0/' }] } });
            }
            return url.pathname.endsWith('broken') ? new Response('', { status: 500 }) : Response.json(RELEASE);
        }));
        afterEach(() => vi.unstubAllGlobals());

        it('with what may be played anywhere first, and passes over what cannot be read', async () => {
            const found: FreeSong[] = [];
            for await (const some of archive.find('night bus', new AbortController().signal)) found.push(...some);
            expect(found.map(({ title, licence: { paid } }) => [title, paid])).toEqual([['Night Bus', true], ['Night Bus', false]]);
        });
    });
});

describe('a kept file', () => {
    const words = { title: 'Näht', artist: 'Lea', licence: BY.url, from: 'https://archive.org/details/lab/1.flac' };
    const read = (bytes: Bytes) => readDetails(async (from, to) => bytes.slice(from, to), bytes.length);
    const sound = (name: string): Bytes => new Uint8Array(readFileSync(join(import.meta.dirname, '..', '..', '..', 'core', 'oj-sound', 'tests', 'files', name)));

    it('says who made it, its licence and where it came from, and sounds as before', async () => {
        const wav = writeWav([new Float32Array(4801)], 48_000) as Bytes;
        for (const file of [sound('tone.flac'), sound('tone.mp3'), wav]) {
            const before = await read(file);
            const once = tagSong(file, words);
            const { title, artist, licence: url, from, seconds } = await read(once);
            expect({ title: before.title ?? title, artist: before.artist ?? artist, url, from }).toEqual({ title: before.title ?? words.title, artist: before.artist ?? words.artist, url: words.licence, from: words.from });
            expect(seconds).toBeCloseTo(before.seconds!, 2);
            // Written again it says it once.
            expect(tagSong(once, words).length).toBeLessThanOrEqual(once.length + 300);
            // The sound itself is the end of the file, or for a WAV its beginning.
            const tail = file === wav ? file.subarray(44) : file.subarray(-2000);
            expect(Buffer.from(once).includes(Buffer.from(tail))).toBe(true);
        }
    });

    it('of ID3 version 3 keeps its picture and its own title', async () => {
        const frame = (id: string, body: number[]) => [...Buffer.from(id), 0, 0, body.length >> 8, body.length & 255, 0, 0, ...body];
        const frames = [...frame('TIT2', [0, ...Buffer.from('Own')]), ...frame('APIC', Array<number>(300).fill(7))];
        const file = Uint8Array.from([...Buffer.from('ID3'), 3, 0, 0, 0, 0, (frames.length + 50) >> 7, (frames.length + 50) & 127, ...frames, ...Array<number>(50).fill(0), ...sound('tone.mp3')]);
        const tagged = tagSong(file, words);
        expect(await read(tagged)).toMatchObject({ title: 'Own', artist: 'Lea', licence: words.licence, from: words.from });
        expect(Buffer.from(tagged).includes(Buffer.alloc(300, 7))).toBe(true);
    });

    it('that is not understood stays as it was', () => {
        const ogg = Uint8Array.from(Buffer.from('OggS and more'));
        expect(tagSong(ogg, words)).toBe(ogg);
        const cut = Uint8Array.from(Buffer.from('fLaC'));
        expect(tagSong(cut, words)).toBe(cut);
    });
});
