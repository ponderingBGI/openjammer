/** A long job: written down as it goes, taken up again after a start, told more while it is at work. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Leg } from '../job';

let job: typeof import('../job');
/** The page loads again: all it knew is gone, what it kept is there. */
const load = async () => {
    vi.resetModules();
    job = await import('../job');
};
beforeEach(load);
afterEach(() => localStorage.clear());

const run = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ ok: true, text: 'Done.', touched: ['bass'] }));
const never = () => new Promise<null>(() => {});
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('a job that is cut off by a start of the app', () => {
    it('goes on in its conversation, or is told what was asked and done', async () => {
        void job.takeOn('The producer', { asked: 'make it longer', sound: '', run }, async (leg) => {
            await leg.run('edit', { lines: 'node pad instrument.synth-pad' });
            leg.said('Now the second verse.');
            return never();
        });
        await settled();
        await load();
        const kept = job.keptJob()!;
        expect(kept.did).toEqual([{ tool: 'edit', args: 'node pad instrument.synth-pad', answer: 'Done.' }]);

        let again: Leg | undefined;
        const words = await job.takeOn('The producer', { asked: '', sound: '', run, kept }, async (leg) => ((again = leg), 'It is longer now.'));
        expect(words).toBe('It is longer now.');
        expect(again!.on).toBe(true);
        expect(again!.words(true)).toBe(job.GO_ON);
        const told = again!.words(false);
        for (const part of ['make it longer', 'node pad instrument.synth-pad', 'Now the second verse.', 'Do not begin anew']) expect(told).toContain(part);
        // Done is done: the next start has nothing to take up.
        expect(job.keptJob()).toBeNull();
        expect(job.lastReport()).toBe('It is longer now.');
    });

    it('is not taken up again when the person stopped it', async () => {
        const done = job.takeOn('The producer', { asked: 'make it longer', sound: '', run }, ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(null))));
        expect(job.keptJob()).not.toBeNull();
        job.stopJob();
        expect(await done).toBeNull();
        expect(job.keptJob()).toBeNull();
        expect(job.useJob.getState().at).toBeNull();
    });
});

describe('something else that is wanted while it is at work', () => {
    it('is told to the one at work, and both hear what comes of it', async () => {
        let end: (words: string) => void = () => {};
        const heard: string[] = [];
        const first = job.takeOn('The producer', { asked: 'make it longer', sound: '', run }, ({ open }) => {
            open((words) => void heard.push(words));
            return new Promise((resolve) => (end = resolve));
        });
        const second = job.takeOn('The producer', { asked: 'and less boring', sound: '', run }, never);
        expect(heard.join()).toContain('and less boring');
        expect(job.keptJob()!.asked).toEqual(['make it longer', 'and less boring']);
        end('Both.');
        expect(await Promise.all([first, second])).toEqual(['Both.', 'Both.']);
    });
});

it('waits for an engine that is started again, and reads once more what that cut off', async () => {
    const { useCoreRuntime } = await import('../../../core/coreRuntime');
    let first = true;
    const cut = async () => {
        if (!first) return { ok: true, text: 'node bass' };
        first = false;
        useCoreRuntime.setState({ status: 'retrying' });
        setTimeout(() => useCoreRuntime.setState({ status: 'live' }), 5);
        return { ok: false, text: 'not connected to the engine' };
    };
    let look = '';
    await job.takeOn('The producer', { asked: 'x', sound: '', run: cut }, async (leg) => ((look = (await leg.run('look', { what: 'patch' })).text), 'ok'));
    expect(look).toBe('node bass');
});

it('does nothing more once it is stopped, also what waited for the engine', async () => {
    const { useCoreRuntime } = await import('../../../core/coreRuntime');
    useCoreRuntime.setState({ status: 'retrying' });
    run.mockClear();
    let answer: { ok: boolean } | undefined;
    const done = job.takeOn('The producer', { asked: 'x', sound: '', run }, async (leg) => {
        answer = await leg.run('edit', { lines: 'del bass' });
        return null;
    });
    await settled();
    job.stopJob();
    expect(await done).toBeNull();
    useCoreRuntime.setState({ status: 'live' });
    await settled();
    expect(answer).toMatchObject({ ok: false });
    expect(run).not.toHaveBeenCalled();
});
