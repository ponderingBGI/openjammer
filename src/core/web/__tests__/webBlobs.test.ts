/**
 * The sounds of the page's project, without a browser: which blobs a patch
 * names, the requests about them as a served engine answers them, and which
 * are let go, with a storage in memory.
 */

import { describe, expect, it } from 'vitest';
import { blobLines, sha256Hex } from '../../coreLive';
import { BlobDesk, givenBlobs, namedBlobs, type BlobContext } from '../webBlobs';
import { memory } from './memoryStorage';

const bytes = (n: number, fill = 7) => new Uint8Array(n).fill(fill);

async function blob(n: number, fill = 7) {
    const b = bytes(n, fill);
    return { bytes: b, hash: await sha256Hex(b) };
}

const patchNaming = (hash: string, name = 'kick.wav') => `node s audio.sample sample=blob:${hash}:${name}\nnode out audio.out\nwire s.audio -> out.audio\n`;

async function desk(writes = true) {
    const world = memory();
    const meta = await world.storage.create('A');
    const failed: string[] = [];
    const made = new BlobDesk(world.storage, meta.id, writes, (why) => failed.push(why));
    await made.open();
    return { world, id: meta.id, desk: made, failed };
}

/** Send bytes as a client does, piece by piece; the last answer. */
async function send(d: BlobDesk, hash: string, b: Uint8Array, context: BlobContext) {
    let last = null;
    for (const line of blobLines(hash, b)) last = await d.answer(line, context);
    return last!;
}

describe('namedBlobs', () => {
    it('finds each blob a patch names, its names and the inputs that read it', () => {
        const a = 'a'.repeat(64);
        const b = 'b'.repeat(64);
        const named = namedBlobs(`node s audio.sample sample=blob:${a}:kick.wav level=1\nset t.sample blob:${a}\nset u.ir blob:${b}:hall.wav\nnode x audio.saw\n`);
        expect([...named.keys()].sort()).toEqual([a, b]);
        expect([...named.get(a)!.names]).toEqual(['kick.wav']);
        expect(named.get(a)!.readers).toEqual(['s.sample', 't.sample']);
        expect(namedBlobs('set s.sample blob:../../etc')).toEqual(new Map());
    });
});

describe('BlobDesk', () => {
    it('takes the bytes the patch lacks, keeps them under their hash and gives them to the engine', async () => {
        const { world, id, desk: d } = await desk();
        const { bytes: b, hash } = await blob(1000);
        const context = { patch: patchNaming(hash), lacking: [hash] };
        const answer = await send(d, hash, b, context);
        expect(answer.text).toBe('ok');
        expect(answer.give?.hash).toBe(hash);
        expect(answer.give?.bytes).toEqual(b);
        expect(world.blobsOf(id).get(hash)).toEqual(b);
        expect(d.has(hash)).toBe(true);
    });

    it('keeps the file of a song a player lacks, and gives the engine its bytes only when something else reads them', async () => {
        const { world, id, desk: d } = await desk();
        const { bytes: b, hash } = await blob(1000);
        expect(await send(d, hash, b, { patch: '', lacking: [], songs: [hash] })).toEqual({ text: 'ok', song: hash });
        expect(world.blobsOf(id).get(hash)).toEqual(b);
        const both = await send(d, hash, b, { patch: '', lacking: [hash], songs: [hash] });
        expect(both.give?.hash).toBe(hash);
        expect(both.song).toBe(hash);
        const patch = `node deck audio.player song=blob:${hash}:a.flac\nnode s audio.sample\n`;
        expect(givenBlobs(patch)).toEqual([]);
        expect(givenBlobs(`${patch}set s.sample blob:${hash}\n`)).toEqual([hash]);
    });

    it('knows a sound that ships with Openjammer, gives it once the page keeps it, and never writes it into the project', async () => {
        const world = memory();
        const meta = await world.storage.create('A');
        const { bytes: b, hash } = await blob(1000);
        let kept: Uint8Array | null = null;
        const d = new BlobDesk(world.storage, meta.id, true, () => {}, () => {}, null, { has: (h) => h === hash, kept: async () => kept });
        await d.open();
        const context = { patch: patchNaming(hash, 'piano.ojs'), lacking: [hash] };
        expect((await d.answer('blobs', context))!.text).toBe(`stored ${hash} 0 shipped "piano.ojs" s.sample\nok`);
        // Still on its way: refused at once, so the client's next edit does not wait for it.
        expect((await d.answer(`fetch ${hash}`, context))!.text).toMatch(/not here either\nrefused$/);
        kept = b;
        expect((await d.answer(`fetch ${hash}`, context))!.text).toBe([...blobLines(hash, b), 'ok'].join('\n'));
        expect(world.blobsOf(meta.id).size).toBe(0);
    });

    it('refuses bytes the patch does not lack, bytes that are not what the hash names, and pieces out of order', async () => {
        const { world, id, desk: d } = await desk();
        const { bytes: b, hash } = await blob(10);
        expect((await send(d, hash, b, { patch: '', lacking: [] })).text).toMatch(/does not lack/);
        const other = bytes(10, 9);
        expect((await send(d, hash, other, { patch: patchNaming(hash), lacking: [hash] })).text).toMatch(/not the ones its hash names/);
        expect((await d.answer(`blob ${hash} 10 5 AAAA`, { patch: patchNaming(hash), lacking: [hash] }))!.text).toMatch(/does not follow/);
        expect((await d.answer(`blob ../../x 10 0 AAAA`, { patch: '', lacking: [] }))!.text).toMatch(/not a hash/);
        expect(world.blobsOf(id).size).toBe(0);
    });

    it('keeps bytes for the library when asked first, and says kept to everyone', async () => {
        const { world, id, desk: d } = await desk();
        const { bytes: b, hash } = await blob(500);
        const context = { patch: '', lacking: [] };
        expect((await d.answer(`keep ${hash} 500`, context))!.text).toBe(`keeping ${hash}\nok`);
        const answer = await send(d, hash, b, context);
        expect(answer).toEqual({ text: 'ok', tell: [`kept ${hash}`] });
        expect(world.blobsOf(id).has(hash)).toBe(true);
        expect(JSON.parse(world.notes.get(`${id}/library.json`)!)).toEqual([hash]);
        // Asked again: there already.
        expect((await d.answer(`keep ${hash} 500`, context))!.text).toBe(`kept ${hash}\nok`);
    });

    it('keeps bytes for the library when asked, though the patch lacks them too, and gives them to the engine', async () => {
        const { world, id, desk: d } = await desk();
        const { bytes: b, hash } = await blob(500);
        const context = { patch: patchNaming(hash), lacking: [hash] };
        expect((await d.answer(`keep ${hash} 500`, context))!.text).toBe(`keeping ${hash}\nok`);
        const answer = await send(d, hash, b, context);
        expect(answer.give?.hash).toBe(hash);
        expect(JSON.parse(world.notes.get(`${id}/library.json`) ?? '[]')).toEqual([hash]);
        // Once the patch names it no more, the library still keeps it.
        const again = new BlobDesk(world.storage, id, true);
        await again.open();
        expect(await again.collect(['node out audio.out\n'])).toEqual([]);
        expect(world.blobsOf(id).has(hash)).toBe(true);
    });

    it('lists the patch’s blobs and the project’s, and fetches only what the patch names', async () => {
        const { desk: d } = await desk();
        const { bytes: b, hash } = await blob(300);
        const absent = 'c'.repeat(64);
        await send(d, hash, b, { patch: patchNaming(hash), lacking: [hash] });
        const context = { patch: `${patchNaming(hash)}set t.sample blob:${absent}:gone.wav\n`, lacking: [absent] };
        // The list comes sorted by hash, then the closing `ok`.
        const listed = [`stored ${hash} 300 here "kick.wav" s.sample`, `stored ${absent} 0 missing "gone.wav" t.sample`].sort((a, b) => a.slice(7, 71).localeCompare(b.slice(7, 71)));
        expect((await d.answer('blobs', context))!.text.split('\n')).toEqual([...listed, 'ok']);
        expect((await d.answer(`fetch ${hash}`, context))!.text).toBe([...blobLines(hash, b), 'ok'].join('\n'));
        expect((await d.answer(`fetch ${hash}`, { patch: '', lacking: [] }))!.text).toMatch(/names no blob/);
        expect((await d.answer(`fetch ${absent}`, context))!.text).toMatch(/not here/);
        // A sound for the song: the bytes the project holds go to the engine, which reads them.
        expect((await d.answer('song sound x', context))!.text).toMatch(/not a hash/);
        expect((await d.answer(`song sound ${absent}`, context))!.text).toMatch(/no blob .* is kept/);
        const sound = (await d.answer(`song sound ${hash}`, context))!;
        expect(sound.give).toEqual({ hash, bytes: b });
        expect(sound.ask).toBe(`song sound ${hash}`);
        expect(await d.answer('song', context)).toBeNull();
    });

    it('decodes a sound for the song off the audio thread when it has a decoder, and says why one is no sound', async () => {
        const world = memory();
        const meta = await world.storage.create('A');
        const { bytes: b, hash } = await blob(64);
        await world.storage.writeBlob(meta.id, hash, b);
        const decoded: string[] = [];
        const d = new BlobDesk(world.storage, meta.id, true, () => {}, () => {}, async (h, bytes) => {
            decoded.push(`${h} ${bytes.length}`);
            return bytes[0] === 0xff ? { why: 'no RIFF' } : { line: `sound ${h} frames=2 rate=48000 channels=1 peaks="0"`, sound: { rate: 48000, channels: 1, samples: new Float32Array(2), attacks: new Uint32Array(0) } };
        });
        await d.open();
        const context = { patch: '', lacking: [] };
        const sound = (await d.answer(`song sound ${hash}`, context))!;
        expect(decoded).toEqual([`${hash} 64`]);
        expect(sound.text).toBe(`sound ${hash} frames=2 rate=48000 channels=1 peaks="0"\nok`);
        expect(sound.sound).toEqual({ hash, sound: { rate: 48000, channels: 1, samples: new Float32Array(2), attacks: new Uint32Array(0) } });
        expect(sound.give).toBeUndefined();
        const odd = new Uint8Array(8).fill(0xff);
        const oddHash = await sha256Hex(odd);
        await d.put(oddHash, odd);
        expect((await d.answer(`song sound ${oddHash}`, context))!.text).toBe('why no RIFF\nrefused');
    });

    it('writes again a blob a write cut short left shorter than its bytes', async () => {
        const world = memory();
        const meta = await world.storage.create('A');
        const { bytes: b, hash } = await blob(64);
        world.blobsOf(meta.id).set(hash, new Uint8Array(0));
        const d = new BlobDesk(world.storage, meta.id, true);
        await d.open();
        expect(await d.bytes(hash)).toBeNull();
        await d.put(hash, b);
        expect(world.blobsOf(meta.id).get(hash)).toEqual(b);
        expect(await d.bytes(hash)).toEqual(b);
    });

    it('reads a blob back only when its bytes are still the ones its hash names', async () => {
        const { world, id, desk: d } = await desk();
        const { bytes: b, hash } = await blob(64);
        await d.put(hash, b);
        world.blobsOf(id).set(hash, bytes(64, 1));
        expect(await d.bytes(hash)).toBeNull();
    });

    it('lets go of what no kept version names, but never the library’s or a sound added since it opened', async () => {
        const world = memory();
        const meta = await world.storage.create('A');
        const kept = await blob(10, 1);
        const old = await blob(10, 2);
        const library = await blob(10, 3);
        for (const b of [kept, old, library]) await world.storage.writeBlob(meta.id, b.hash, b.bytes);
        await world.storage.writeNote(meta.id, 'library.json', JSON.stringify([library.hash]));
        const d = new BlobDesk(world.storage, meta.id, true);
        await d.open();
        const added = await blob(10, 4);
        await d.put(added.hash, added.bytes);
        expect(await d.collect([patchNaming(kept.hash), 'node out audio.out\n'])).toEqual([old.hash]);
        expect([...world.blobsOf(meta.id).keys()].sort()).toEqual([kept.hash, library.hash, added.hash].sort());
    });

    it('never says a sound is kept while it is being let go', async () => {
        const world = memory();
        const meta = await world.storage.create('A');
        const first = await blob(10, 5);
        const asked = await blob(10, 6);
        for (const b of [first, asked]) await world.storage.writeBlob(meta.id, b.hash, b.bytes);
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => (release = resolve));
        const remove = world.storage.deleteBlob;
        world.storage.deleteBlob = async (id, hash) => {
            await gate;
            await remove(id, hash);
        };
        const d = new BlobDesk(world.storage, meta.id, true);
        await d.open();
        const collected = d.collect(['node out audio.out\n']);
        // A client keeps a sound while the collection waits on its first delete.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const kept = d.answer(`keep ${asked.hash} 10`, { patch: '', lacking: [] });
        await new Promise((resolve) => setTimeout(resolve, 0));
        release();
        await collected;
        const answer = (await kept)!.text;
        // Either it is there and kept, or the client is asked for its bytes: never kept and gone.
        if (answer.startsWith('kept')) expect(world.blobsOf(meta.id).has(asked.hash)).toBe(true);
        else expect(answer).toBe(`keeping ${asked.hash}\nok`);
    });

    it('lets go of nothing while the library’s list cannot be read, and does not write over it', async () => {
        for (const unreadable of ['read', 'parse'] as const) {
            const world = memory();
            const meta = await world.storage.create('A');
            const library = await blob(10, 3);
            await world.storage.writeBlob(meta.id, library.hash, library.bytes);
            if (unreadable === 'read') {
                await world.storage.writeNote(meta.id, 'library.json', JSON.stringify([library.hash]));
                world.storage.readNote = async () => {
                    throw new Error('NotReadableError: the disk did not answer');
                };
            } else world.notes.set(`${meta.id}/library.json`, '["' + library.hash);
            const before = world.notes.get(`${meta.id}/library.json`);
            const failed: string[] = [];
            const d = new BlobDesk(world.storage, meta.id, true, (why) => failed.push(why));
            await d.open();
            expect(await d.collect(['node out audio.out\n'])).toEqual([]);
            expect(world.blobsOf(meta.id).has(library.hash)).toBe(true);
            // A sound kept for the library now is held, and said not saved, rather than written over the list.
            const added = await blob(10, 4);
            expect((await d.answer(`keep ${added.hash} 10`, { patch: '', lacking: [] }))?.text).toMatch(/keeping/);
            await send(d, added.hash, added.bytes, { patch: '', lacking: [] });
            expect(world.notes.get(`${meta.id}/library.json`)).toBe(before);
            expect(failed).toEqual([expect.stringMatching(/could not be read/)]);
            expect(d.behind).toBe(true);
        }
    });

    it('holds the bytes in memory when there is no storage, or the write fails, and says why', async () => {
        const none = new BlobDesk(null, null, false);
        const { bytes: b, hash } = await blob(20);
        await none.put(hash, b);
        expect(await none.bytes(hash)).toEqual(b);
        expect(await none.collect([])).toEqual([]);

        const { world, desk: d, failed } = await desk();
        world.storage.writeBlob = async () => {
            throw new Error('QuotaExceededError: the disk is full');
        };
        await d.put(hash, b);
        expect(failed).toEqual(['QuotaExceededError: the disk is full']);
        expect(await d.bytes(hash)).toEqual(b);
    });

    it('writes again what failed, once asked, and says so once it is all written', async () => {
        const { world, id, failed } = await desk();
        const caught: number[] = [];
        const tracked = new BlobDesk(world.storage, id, true, (why) => failed.push(why), () => caught.push(1));
        await tracked.open();
        const { bytes: b, hash } = await blob(20);
        const write = world.storage.writeBlob;
        world.storage.writeBlob = async () => {
            throw new Error('QuotaExceededError: the disk is full');
        };
        await tracked.put(hash, b);
        expect(tracked.behind).toBe(true);
        // Still full: tried, said again, still held.
        expect(await tracked.retry()).toBe(false);
        expect(failed).toEqual(['QuotaExceededError: the disk is full', 'QuotaExceededError: the disk is full']);
        expect(world.blobsOf(id).size).toBe(0);
        expect(caught).toEqual([]);
        // Room again: written, let go from memory, said once.
        world.storage.writeBlob = write;
        expect(await tracked.retry()).toBe(true);
        expect(world.blobsOf(id).get(hash)).toEqual(b);
        expect(tracked.behind).toBe(false);
        expect(await tracked.bytes(hash)).toEqual(b);
        expect(caught).toEqual([1]);
        expect(await tracked.retry()).toBe(true);
        expect(caught).toEqual([1]);
    });

    it('writes the library again when its write failed', async () => {
        const { world, id } = await desk();
        const caught: number[] = [];
        const failed: string[] = [];
        const d = new BlobDesk(world.storage, id, true, (why) => failed.push(why), () => caught.push(1));
        await d.open();
        const { bytes: b, hash } = await blob(20);
        const write = world.storage.writeNote;
        world.storage.writeNote = async () => {
            throw new Error('the disk is full');
        };
        expect((await d.answer(`keep ${hash} ${b.length}`, { patch: '', lacking: [] }))?.text).toBe(`keeping ${hash}\nok`);
        expect((await send(d, hash, b, { patch: '', lacking: [] })).text).toBe('ok');
        expect(failed).toEqual(['the disk is full']);
        expect(d.behind).toBe(true);
        world.storage.writeNote = write;
        expect(await d.retry()).toBe(true);
        expect(JSON.parse(world.notes.get(`${id}/library.json`) ?? '[]')).toEqual([hash]);
        expect(caught).toEqual([1]);
    });

    it('writes the library again when a sound it failed to keep is kept again', async () => {
        const { world, id } = await desk();
        const caught: number[] = [];
        const d = new BlobDesk(world.storage, id, true, () => {}, () => caught.push(1));
        await d.open();
        const { bytes: b, hash } = await blob(20);
        const write = world.storage.writeNote;
        world.storage.writeNote = async () => {
            throw new Error('the disk is full');
        };
        await d.answer(`keep ${hash} ${b.length}`, { patch: '', lacking: [] });
        await send(d, hash, b, { patch: '', lacking: [] });
        expect(world.notes.get(`${id}/library.json`)).toBeUndefined();
        world.storage.writeNote = write;
        // The sound is here, so this keep answers at once: it is the list that is written.
        expect((await d.answer(`keep ${hash} ${b.length}`, { patch: '', lacking: [] }))?.text).toBe(`kept ${hash}\nok`);
        expect(JSON.parse(world.notes.get(`${id}/library.json`) ?? '[]')).toEqual([hash]);
        expect(d.behind).toBe(false);
        expect(caught).toEqual([1]);
    });

    it('writes nothing in a tab that does not hold the project', async () => {
        const { world, id, desk: d } = await desk(false);
        const { bytes: b, hash } = await blob(20);
        await send(d, hash, b, { patch: patchNaming(hash), lacking: [hash] });
        expect(world.blobsOf(id).size).toBe(0);
        expect(d.has(hash)).toBe(true);
    });

    it('keeps nothing for the library in a tab that does not hold the project, though it plays what the patch lacks', async () => {
        const { world, id, desk: d } = await desk(false);
        const { bytes: b, hash } = await blob(20);
        expect((await d.answer(`keep ${hash} ${b.length}`, { patch: '', lacking: [] }))?.text).toMatch(/open in another tab\nrefused$/);
        // The bytes the patch lacks are still taken, in memory, so the tab plays.
        expect((await send(d, hash, b, { patch: patchNaming(hash), lacking: [hash] })).give?.hash).toBe(hash);
        expect((await d.answer(`keep ${hash} ${b.length}`, { patch: '', lacking: [] }))?.text).toMatch(/refused$/);
        expect(world.notes.get(`${id}/library.json`)).toBeUndefined();
    });
});
