/** Bringing what reads sound files, in a page whose network comes and goes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETRY_MS, untilHere } from '../soundFiles';
import { soundDecoder } from '../webDecode';

const MODULE = new ArrayBuffer(4);

describe('what reads sound files', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    function page() {
        const at = { offline: true, asked: 0, late: [] as string[] };
        const reader = untilHere(
            async () => {
                at.asked++;
                if (at.offline) throw new Error('no network');
                return MODULE;
            },
            (why) => at.late.push(why),
        );
        return { at, reader };
    }

    it('is asked for once for all who wait, again after a while, and at once when the browser is online', async () => {
        const { at, reader } = page();
        const got: ArrayBuffer[] = [];
        for (let i = 0; i < 3; i++) void reader.files().then((module) => got.push(module));
        await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
        expect(at).toMatchObject({ asked: 1, late: ['no network'] });
        await vi.advanceTimersByTimeAsync(1);
        expect(at.asked).toBe(2);
        expect(got).toEqual([]);
        at.offline = false;
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
        expect(got).toEqual([MODULE, MODULE, MODULE]);
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(2 * RETRY_MS);
        expect(await reader.files()).toBe(MODULE);
        expect(at.asked).toBe(3);
    });

    it('is not asked for again once the page closed its engine', async () => {
        const { at, reader } = page();
        void reader.files();
        reader.close();
        await vi.advanceTimersByTimeAsync(2 * RETRY_MS);
        window.dispatchEvent(new Event('online'));
        expect(at).toMatchObject({ asked: 1, late: [] });
    });

    it('goes to the worker with the first sound alone, also when two waited for it', async () => {
        const { at, reader } = page();
        const jobs: { id: number; files?: ArrayBuffer }[] = [];
        const decoder = soundDecoder(reader.files, () => {
            const worker = {
                onmessage: null as ((event: MessageEvent) => void) | null,
                postMessage(job: { id: number; files?: ArrayBuffer }) {
                    jobs.push(job);
                    setTimeout(() => worker.onmessage?.({ data: { type: 'decoded', id: job.id, line: `sound ${job.id}`, sound: {} } } as MessageEvent));
                },
                terminate() {},
            };
            return worker as unknown as Worker;
        });
        const both = Promise.all([decoder.decode('ab', new Uint8Array(1)), decoder.decode('cd', new Uint8Array(1))]);
        await vi.advanceTimersByTimeAsync(0);
        expect(jobs).toEqual([]);
        at.offline = false;
        await vi.advanceTimersByTimeAsync(RETRY_MS);
        // The worker's answers.
        await vi.advanceTimersByTimeAsync(1);
        expect(await both).toMatchObject([{ line: 'sound 1' }, { line: 'sound 2' }]);
        expect(jobs.map((job) => !!job.files)).toEqual([true, false]);
        // The page's own copy stays whole for the next worker.
        expect((await reader.files()).byteLength).toBe(4);
        decoder.close();
    });
});
