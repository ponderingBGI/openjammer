import { afterEach, describe, expect, it } from 'vitest';
import { insidesOf, renderInPage, setRenderSource } from '../webRender';
import type { RenderJob } from '../webRenderJob';

describe('a render in a page, before its worker', () => {
    afterEach(() => setRenderSource(null));

    it('ends with why when the engine that plays stopped and gives no snapshot', async () => {
        let made = 0;
        setRenderSource({
            engine: new ArrayBuffer(8),
            files: async () => new ArrayBuffer(8),
            kinds: [],
            snapshot: () => Promise.reject(new Error('the engine in this page stopped: unreachable')),
            bytes: async () => null,
        });
        const done = await renderInPage({ length: 'song' }, 'Song.wav', {}, () => {
            made++;
            throw new Error('no worker is made for a render of nothing');
        }).done;
        expect(done).toEqual({ status: 'failed', why: 'the engine in this page stopped: unreachable', notes: [] });
        expect(made).toBe(0);
    });

    it('reads no more of the bytes once it is stopped while it reads them', async () => {
        const [a, b, c] = ['a', 'b', 'c'].map((x) => x.repeat(64));
        const asked: string[] = [];
        let give: (bytes: Uint8Array) => void = () => {};
        setRenderSource({
            engine: new ArrayBuffer(8),
            files: async () => new ArrayBuffer(8),
            kinds: [],
            snapshot: async () => ({ patch: `set o.x blob:${a}\nset o.y blob:${b}\nset o.z blob:${c}\n`, song: '' }),
            bytes: (hash) => {
                asked.push(hash);
                return new Promise<Uint8Array>((resolve) => (give = resolve));
            },
        });
        let made = 0;
        const running = renderInPage({ length: 'song' }, 'Song.wav', {}, () => {
            made++;
            throw new Error('no worker is made for a render that was stopped');
        });
        while (!asked.length) await new Promise((resolve) => setTimeout(resolve, 0));
        running.cancel();
        expect(await running.done).toEqual({ status: 'cancelled', notes: [] });
        give(new Uint8Array([1]));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(asked).toEqual([a]);
        expect(made).toBe(0);
    });

    it('hands the worker the bytes a patch inside a kind names, through kinds inside kinds', async () => {
        const [deep, other, unused] = ['a', 'b', 'c'].map((c) => c.repeat(64));
        const kinds = [
            { id: 't.outer', manifest: 'kind t.outer', inside: 'node i t.inner\n' },
            { id: 't.inner', manifest: 'kind t.inner', inside: `node c audio.convolution impulse=blob:${deep}:hall.wav\n` },
            { id: 't.unused', manifest: 'kind t.unused', inside: `node c audio.convolution impulse=blob:${unused}\n` },
        ];
        expect(insidesOf('node o t.outer\nnode p t.outer\n', kinds)).toEqual(['node i t.inner\n', kinds[1]!.inside]);
        const held: Record<string, Uint8Array> = { [deep]: new Uint8Array([1]), [other]: new Uint8Array([2]), [unused]: new Uint8Array([3]) };
        setRenderSource({
            engine: new ArrayBuffer(8),
            files: async () => new ArrayBuffer(8),
            kinds,
            snapshot: async () => ({ patch: `node g group.1\nset o.x blob:${other}\n`, song: '', own: 'group.1\ngroup.1 node o t.outer\n' }),
            bytes: async (hash) => held[hash] ?? null,
        });
        const sent = new Promise<RenderJob>((resolve) => {
            const running = renderInPage({ length: 'song' }, 'Song.wav', {}, () => {
                const worker = { postMessage: (data: { job: RenderJob }) => (resolve(data.job), running.cancel()), terminate() {} };
                return worker as unknown as Worker;
            });
        });
        const job = await sent;
        expect(Object.keys(job.blobs).sort()).toEqual([deep, other]);
        expect(job.own).toBe('group.1\ngroup.1 node o t.outer\n');
    });
});
