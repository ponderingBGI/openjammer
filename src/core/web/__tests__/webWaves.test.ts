/** The songs of a page's players, read in a worker: a stand-in for it here. */

import { describe, expect, it } from 'vitest';
import type { SongNews } from '../webEngine';
import { SongReader, type WaveJob, type WaveSaid } from '../webWaves';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);
const turn = () => new Promise((resolve) => setTimeout(resolve));

class FakeWorker {
    onmessage: ((event: MessageEvent<WaveSaid>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    jobs: WaveJob[] = [];
    gone = false;
    postMessage(job: WaveJob) {
        this.jobs.push(job);
    }
    terminate() {
        this.gone = true;
    }
    say(news: SongNews, lines?: string) {
        this.onmessage?.({ data: { type: 'wave', news, lines } } as MessageEvent<WaveSaid>);
    }
}

function reader(held = [A, B, C], files = async () => new ArrayBuffer(4)) {
    const workers: FakeWorker[] = [];
    const given: [string, SongNews][] = [];
    const told: string[] = [];
    const made = new SongReader(
        files,
        async (hash) => (held.includes(hash) ? new Uint8Array(3) : null),
        (hash, news) => given.push([hash, news]),
        (line) => told.push(line),
        () => {
            const worker = new FakeWorker();
            workers.push(worker);
            return worker as unknown as Worker;
        },
    );
    return { workers, given, told, songs: made, held };
}

const HEAD = { rate: 48000, channels: 2, frames: 9 };
const END = { bpm: '120', first: '0', onsets: new Uint8Array(0) };

describe('SongReader', () => {
    it('reads a song once for its players, gives each piece on, and then answers wave at once', async () => {
        const { workers, given, songs } = reader();
        songs.play([A]);
        songs.play([A]);
        await turn();
        expect(workers).toHaveLength(1);
        expect(workers[0]!.jobs.map(({ hash, play, files }) => [hash, play, !!files])).toEqual([[A, true, true]]);
        const part = { part: new Uint8Array(8) };
        workers[0]!.say(HEAD);
        workers[0]!.say(part);
        workers[0]!.say(END, `wave ${A} frames=9`);
        expect(given).toEqual([[A, HEAD], [A, part], [A, END]]);
        expect(await songs.answer(`wave ${A}`)).toEqual({ text: `wave ${A} frames=9\nok` });
        songs.play([B]);
        await turn();
        expect(workers[0]!.jobs[1]).toMatchObject({ hash: B, files: undefined });
    });

    it('waits for what reads files, says nothing meanwhile, and then reads the song', async () => {
        let here: (module: ArrayBuffer) => void = () => {};
        const { workers, given, told, songs } = reader(undefined, () => new Promise((resolve) => (here = resolve)));
        expect(await songs.answer(`wave ${B}`)).toEqual({ text: `wave ${B} waits\nok` });
        songs.play([A]);
        await turn();
        expect([workers, given, told]).toEqual([[], [], []]);
        here(new ArrayBuffer(4));
        await turn();
        expect(workers[0]!.jobs.map((job) => job.hash)).toEqual([A]);
    });

    it('looks at a song nobody plays, says waved, and gives the engine nothing of it', async () => {
        const { workers, given, told, songs } = reader();
        expect(await songs.answer(`wave ${A}`)).toEqual({ text: `wave ${A} waits\nok` });
        await turn();
        expect(workers[0]!.jobs[0]).toMatchObject({ hash: A, play: false });
        workers[0]!.say(HEAD);
        workers[0]!.say({ why: 'it is a picture' });
        expect(given).toEqual([]);
        expect(told).toEqual([`waved ${A}`]);
        expect((await songs.answer(`wave ${A}`)).text).toBe(`why blob ${A} cannot be drawn: it is a picture\nrefused`);
        expect((await songs.answer(`wave ${'d'.repeat(64)}`)).text).toMatch(/is kept in this project\nrefused$/);
        expect((await songs.answer('wave ../x')).text).toMatch(/refused$/);
    });

    it('looks at a song the project does not keep, once, and has the lines for a player then', async () => {
        const { workers, told, songs } = reader([]);
        const bytes = new Uint8Array([1, 2, 3]);
        const looks = [songs.look(bytes), songs.look(bytes)];
        await new Promise((resolve) => setTimeout(resolve, 20));
        const [{ hash }] = workers[0]!.jobs as [WaveJob];
        expect(workers[0]!.jobs).toMatchObject([{ play: false, bytes }]);
        workers[0]!.say(END, 'found');
        expect(await Promise.all([...looks, songs.look(bytes)])).toEqual(['found', 'found', 'found']);
        expect(told).toEqual([]);
        expect(await songs.answer(`wave ${hash}`)).toEqual({ text: 'found\nok' });
        const bad = songs.look(new Uint8Array(1));
        await new Promise((resolve) => setTimeout(resolve, 20));
        workers[0]!.say({ why: 'it is a picture' });
        expect(await bad).toBeNull();
    });

    it('puts a drawing off for a song to play, and takes it up again', async () => {
        const { workers, told, songs } = reader();
        await songs.answer(`wave ${A}`);
        await songs.answer(`wave ${B}`);
        await turn();
        songs.play([C]);
        await turn();
        expect(workers).toHaveLength(2);
        expect(workers[0]!.gone).toBe(true);
        workers[1]!.say(END, 'c');
        await turn();
        workers[1]!.say(END, 'a');
        await turn();
        workers[1]!.say(END, 'b');
        expect(workers[1]!.jobs.map((job) => job.hash)).toEqual([C, A, B]);
        expect(told).toEqual([`waved ${A}`, `waved ${B}`]);
    });

    it('says a song whose file is not here, and reads it once it came', async () => {
        const { workers, given, songs, held } = reader([]);
        songs.play([A]);
        await turn();
        expect(given).toEqual([[A, { lost: true }]]);
        held.push(A);
        songs.play([A]);
        await turn();
        expect(workers[0]!.jobs).toHaveLength(1);
    });

    it('goes on with the next song when the worker stops', async () => {
        const { workers, given, songs } = reader();
        songs.play([A, B]);
        await turn();
        workers[0]!.onerror?.({ message: 'out of memory', preventDefault() {} } as unknown as ErrorEvent);
        await turn();
        expect(given).toEqual([[A, { why: 'the worker that reads songs stopped: out of memory' }]]);
        expect(workers[1]!.jobs[0]).toMatchObject({ hash: B, play: true });
    });
});
