/**
 * A row of takes: each next take is asked for only when the one before is
 * done; Stop ends the row and stops the job; a failure ends it; nothing runs
 * by itself.
 */

import { describe, expect, it, vi } from 'vitest';
import { nextCount, TakeSeries, type SeriesState } from '../pictureSeries';
import type { JobEnd } from '../coreJobs';

function rig({ another = async () => true }: { another?: (node: string) => Promise<boolean | 'answered'> } = {}) {
    const listeners = new Set<(node: string, end: JobEnd) => void>();
    const states: SeriesState[] = [];
    const deps = {
        onEnd: vi.fn((listener: (node: string, end: JobEnd) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        }),
        another: vi.fn(another),
        cancel: vi.fn(async () => undefined),
        changed: (state: SeriesState) => states.push(state),
    };
    const series = new TakeSeries(deps);
    const end = async (node: string, what: JobEnd) => {
        for (const listener of [...listeners]) listener(node, what);
        await Promise.resolve();
        await Promise.resolve();
    };
    return { series, deps, end, states, listening: () => listeners.size };
}

describe('a row of takes', () => {
    it('asks for each next take when the one before is done, and ends after the last', async () => {
        const { series, deps, end } = rig();
        const done = series.begin(4, async () => 'gen');
        await Promise.resolve();
        expect(deps.another).not.toHaveBeenCalled();
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('gen', 'done');
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(3);
        expect(series.state).toMatchObject({ total: 4, done: 3, running: true });
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(3);
        expect(await done).toBe('done');
        expect(series.state).toMatchObject({ total: 4, done: 4, running: false, ended: 'done' });
    });

    it('a next take answered at once by a kept result counts as done, with no job end to wait for', async () => {
        let asked = 0;
        const { series, deps, end } = rig({ another: async () => (++asked === 1 ? 'answered' : true) });
        const done = series.begin(3, async () => 'gen');
        await Promise.resolve();
        await end('gen', 'done');
        await Promise.resolve();
        await Promise.resolve();
        // The second was answered from what was kept: the third is asked for at once.
        expect(deps.another).toHaveBeenCalledTimes(2);
        expect(series.state).toMatchObject({ done: 2, running: true });
        await end('gen', 'done');
        expect(await done).toBe('done');
    });

    it('a row of one is Make alone', async () => {
        const { series, deps, end } = rig();
        const done = series.begin(1, async () => 'gen');
        await Promise.resolve();
        await end('gen', 'done');
        expect(await done).toBe('done');
        expect(deps.another).not.toHaveBeenCalled();
    });

    it('Stop in the middle stops the job and asks for nothing more', async () => {
        const { series, deps, end, listening } = rig();
        const done = series.begin(4, async () => 'gen');
        await Promise.resolve();
        await end('gen', 'done');
        series.stop();
        expect(deps.cancel).toHaveBeenCalledWith('gen');
        expect(await done).toBe('stopped');
        // The job's own `stopped`, and any `done` after, ask for nothing.
        await end('gen', 'stopped');
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(1);
        expect(listening()).toBe(0);
        expect(series.state).toMatchObject({ done: 1, running: false, ended: 'stopped' });
    });

    it('a failure in the middle ends the row', async () => {
        const { series, deps, end } = rig();
        const done = series.begin(4, async () => 'gen');
        await Promise.resolve();
        await end('gen', 'done');
        await end('gen', 'failed');
        expect(await done).toBe('failed');
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(1);
        expect(deps.cancel).not.toHaveBeenCalled();
    });

    it('a job stopped elsewhere (the card, another page) ends the row', async () => {
        const { series, end } = rig();
        const done = series.begin(2, async () => 'gen');
        await Promise.resolve();
        await end('gen', 'stopped');
        expect(await done).toBe('stopped');
    });

    it('a next take the engine refuses ends the row as failed', async () => {
        const { series, end } = rig({ another: async () => false });
        const done = series.begin(2, async () => 'gen');
        await Promise.resolve();
        await end('gen', 'done');
        expect(await done).toBe('failed');
    });

    it('hears only its own node', async () => {
        const { series, deps, end } = rig();
        void series.begin(2, async () => 'gen');
        await Promise.resolve();
        await end('other', 'done');
        await end('other', 'failed');
        expect(deps.another).not.toHaveBeenCalled();
        expect(series.state.running).toBe(true);
    });

    it('reads an end heard before Make said its node (a node Make added)', async () => {
        const { series, deps, end } = rig();
        let made!: (node: string) => void;
        const done = series.begin(2, () => new Promise<string>((resolve) => (made = resolve)));
        await end('codex', 'done');
        expect(deps.another).not.toHaveBeenCalled();
        made('codex');
        await Promise.resolve();
        await Promise.resolve();
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('codex', 'done');
        expect(await done).toBe('done');
    });

    it('ends at once when Make asked for nothing', async () => {
        const { series, deps } = rig();
        expect(await series.begin(4, async () => null)).toBe('none');
        expect(await series.begin(4, async () => {
            throw new Error('gone');
        })).toBe('none');
        expect(deps.another).not.toHaveBeenCalled();
    });

    it('a new row stops the one before', async () => {
        const { series, deps, end } = rig();
        const first = series.begin(4, async () => 'gen');
        await Promise.resolve();
        const second = series.begin(2, async () => 'gen');
        expect(await first).toBe('stopped');
        await Promise.resolve();
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('gen', 'done');
        expect(await second).toBe('done');
    });

    it('close lets go: nothing is heard after', async () => {
        const { series, deps, end, listening } = rig();
        const done = series.begin(4, async () => 'gen');
        await Promise.resolve();
        series.close();
        expect(await done).toBe('stopped');
        expect(listening()).toBe(0);
        await end('gen', 'done');
        expect(deps.another).not.toHaveBeenCalled();
    });
});

describe('how many', () => {
    it('steps through 1, 2 and 4 and stays within them', () => {
        expect(nextCount(1)).toBe(2);
        expect(nextCount(2)).toBe(4);
        expect(nextCount(4)).toBe(4);
        expect(nextCount(4, -1)).toBe(2);
        expect(nextCount(1, -1)).toBe(1);
        expect(nextCount(3)).toBe(2);
    });
});
