/**
 * A row of takes: each next take is asked for only when the one before is
 * done; Stop ends the row and stops the job; a failure ends it; nothing runs
 * by itself.
 */

import { describe, expect, it, vi } from 'vitest';
import { nextCount, TakeSeries, type Asked, type SeriesState } from '../pictureSeries';
import type { JobEnd } from '../coreJobs';

/** Make came to a job on `node`. */
const job = (node: string): Asked => ({ node, answered: false });
/** Make, answered when the test says which node: `hold` is given the answer. */
const answerLater = (hold: (answer: (node: string) => void) => void) => new Promise<Asked>((resolve) => hold((node) => resolve(job(node))));

function rig({ another = async () => true }: { another?: (node: string) => Promise<boolean | 'answered'> } = {}) {
    const listeners = new Set<(node: string, end: JobEnd) => void>();
    const beginners = new Set<(node: string) => void>();
    const states: SeriesState[] = [];
    const deps = {
        onEnd: vi.fn((listener: (node: string, end: JobEnd) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        }),
        onBegin: vi.fn((listener: (node: string) => void) => {
            beginners.add(listener);
            return () => beginners.delete(listener);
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
    /** A job of `node` begins (`job <node> started`, or `waiting` for its worker). */
    const begins = (node: string) => {
        for (const listener of [...beginners]) listener(node);
    };
    return { series, deps, end, begins, states, listening: () => listeners.size + beginners.size };
}

describe('a row of takes', () => {
    it('asks for each next take when the one before is done, and ends after the last', async () => {
        const { series, deps, end } = rig();
        const done = series.begin(4, async () => job('gen'));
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
        const done = series.begin(3, async () => job('gen'));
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

    it('Make answered by a kept result, with no end said: that take is done at once and the next is asked', async () => {
        const { series, deps, end } = rig();
        const done = series.begin(2, async () => ({ node: 'gen', answered: true }));
        await Promise.resolve();
        await Promise.resolve();
        expect(series.state).toMatchObject({ total: 2, done: 1, running: true });
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('gen', 'done');
        expect(await done).toBe('done');
        // A row of one answered from what was kept ends at once, done.
        expect(await series.begin(1, async () => ({ node: 'gen', answered: true }))).toBe('done');
    });

    it('a kept answer and its own `done kept` said just before it are one take, not two', async () => {
        let say: (node: string, what: JobEnd) => Promise<void> = async () => undefined;
        let asked = 0;
        // The engine says `job gen done kept` and only then answers the press `making gen kept`.
        const { series, deps, end } = rig({
            another: async (node) => {
                if (++asked > 1) return true;
                await say(node, 'done');
                return 'answered';
            },
        });
        say = end;
        const done = series.begin(4, () => end('gen', 'done').then(() => ({ node: 'gen', answered: true })));
        await new Promise((resolve) => setTimeout(resolve, 0));
        // Make and the second take were kept: two done, the third asked, and nothing asked twice.
        expect(series.state).toMatchObject({ done: 2, running: true });
        expect(deps.another).toHaveBeenCalledTimes(2);
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(3);
        await end('gen', 'done');
        expect(await done).toBe('done');
        expect(series.state).toMatchObject({ total: 4, done: 4 });
    });

    it('a next take\'s `done` heard before its press is answered is that take\'s, once the press says a job was asked', async () => {
        let say: (node: string, what: JobEnd) => Promise<void> = async () => undefined;
        let asked = 0;
        const { series, deps, end } = rig({
            another: async (node) => {
                // A quick job: its end is said in the same read as the press's answer, just before it.
                if (++asked === 1) await say(node, 'done');
                return true;
            },
        });
        say = end;
        const done = series.begin(3, async () => job('gen'));
        await Promise.resolve();
        await end('gen', 'done');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(series.state).toMatchObject({ done: 2, running: true });
        expect(deps.another).toHaveBeenCalledTimes(2);
        await end('gen', 'done');
        expect(await done).toBe('done');
    });

    it('a replacing Make answered by a kept result: the replaced job\'s end and the kept end are not two takes', async () => {
        const { series, deps, end } = rig();
        const done = series.begin(2, () => end('gen', 'stopped').then(() => end('gen', 'done')).then(() => ({ node: 'gen', answered: true })), { replacing: true });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(series.state).toMatchObject({ done: 1, running: true });
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('gen', 'done');
        expect(await done).toBe('done');
    });

    it('a row of one is Make alone', async () => {
        const { series, deps, end } = rig();
        const done = series.begin(1, async () => job('gen'));
        await Promise.resolve();
        await end('gen', 'done');
        expect(await done).toBe('done');
        expect(deps.another).not.toHaveBeenCalled();
    });

    it('Stop in the middle stops the job and asks for nothing more', async () => {
        const { series, deps, end, listening } = rig();
        const done = series.begin(4, async () => job('gen'));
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
        const done = series.begin(4, async () => job('gen'));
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
        const done = series.begin(2, async () => job('gen'));
        await Promise.resolve();
        await end('gen', 'stopped');
        expect(await done).toBe('stopped');
    });

    it('a next take the engine refuses ends the row as failed', async () => {
        const { series, end } = rig({ another: async () => false });
        const done = series.begin(2, async () => job('gen'));
        await Promise.resolve();
        await end('gen', 'done');
        expect(await done).toBe('failed');
    });

    it('hears only its own node', async () => {
        const { series, deps, end } = rig();
        void series.begin(2, async () => job('gen'));
        await Promise.resolve();
        await end('other', 'done');
        await end('other', 'failed');
        expect(deps.another).not.toHaveBeenCalled();
        expect(series.state.running).toBe(true);
    });

    it('reads an end heard before Make said its node (a node Make added)', async () => {
        const { series, deps, end } = rig();
        let made!: (node: string) => void;
        const done = series.begin(2, () => answerLater((answer) => (made = answer)));
        await end('codex', 'done');
        expect(deps.another).not.toHaveBeenCalled();
        made('codex');
        await Promise.resolve();
        await Promise.resolve();
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('codex', 'done');
        expect(await done).toBe('done');
    });

    it('Stop before Make is answered stops the job once its node is known', async () => {
        const { series, deps } = rig();
        let made!: (node: string) => void;
        const done = series.begin(2, () => answerLater((answer) => (made = answer)));
        series.stop();
        expect(series.state).toMatchObject({ running: false, ended: 'stopped' });
        // Which node is not known yet: nothing to cancel.
        expect(deps.cancel).not.toHaveBeenCalled();
        made('codex');
        expect(await done).toBe('stopped');
        expect(deps.cancel).toHaveBeenCalledWith('codex');
        expect(deps.another).not.toHaveBeenCalled();
    });

    it('Stop before a new generator is made and pressed stops its job once it is', async () => {
        const { series, deps } = rig();
        let made!: (asked: Asked | null) => void;
        void series.begin(1, () => new Promise<Asked | null>((resolve) => (made = resolve)));
        series.stop();
        made(null);
        await Promise.resolve();
        await Promise.resolve();
        // Nothing was asked: nothing to stop.
        expect(deps.cancel).not.toHaveBeenCalled();
    });

    it('Stop between two takes stops the next take once its press is answered', async () => {
        let pressed!: (asked: boolean) => void;
        const { series, deps, end } = rig({ another: () => new Promise<boolean>((resolve) => (pressed = resolve)) });
        const done = series.begin(4, async () => job('gen'));
        await Promise.resolve();
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(1);
        series.stop();
        expect(await done).toBe('stopped');
        // The next take's press may still be on its way behind its edit: the cancel now can overtake it.
        const before = deps.cancel.mock.calls.length;
        pressed(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(deps.cancel.mock.calls.length).toBe(before + 1);
        expect(deps.cancel).toHaveBeenLastCalledWith('gen');
        expect(deps.another).toHaveBeenCalledTimes(1);
    });

    it('a press answered after the row ended by itself cancels nothing', async () => {
        let pressed!: (asked: boolean) => void;
        const { series, deps, end } = rig({ another: () => new Promise<boolean>((resolve) => (pressed = resolve)) });
        const done = series.begin(2, async () => job('gen'));
        await Promise.resolve();
        await end('gen', 'done');
        // Stopped elsewhere (the card): the row ends, and no Stop of its own was pressed.
        await end('gen', 'stopped');
        expect(await done).toBe('stopped');
        pressed(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(deps.cancel).not.toHaveBeenCalled();
    });

    it('a press that replaces a running job: the replaced job\'s end is not the row\'s', async () => {
        const { series, deps, end, begins } = rig();
        let answered!: (node: string) => void;
        const done = series.begin(2, () => answerLater((answer) => (answered = answer)), { replacing: true });
        // The engine ends the job it replaces, then begins the new one, then answers the press.
        await end('gen', 'stopped');
        begins('gen');
        answered('gen');
        await Promise.resolve();
        await Promise.resolve();
        expect(series.state).toMatchObject({ total: 2, done: 0, running: true });
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('gen', 'done');
        expect(await done).toBe('done');
    });

    it('a replacing press: the replaced job ending by itself first is not the row\'s either', async () => {
        const { series, deps, end, begins } = rig();
        let answered!: (node: string) => void;
        const done = series.begin(2, () => answerLater((answer) => (answered = answer)), { replacing: true });
        await end('gen', 'done');
        begins('gen');
        answered('gen');
        await Promise.resolve();
        await Promise.resolve();
        expect(deps.another).not.toHaveBeenCalled();
        expect(series.state).toMatchObject({ done: 0, running: true });
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('gen', 'done');
        expect(await done).toBe('done');
    });

    it('a replacing press whose job could not begin: the old job\'s end is let go, the failure is the row\'s', async () => {
        const { series, end } = rig();
        let answered!: (node: string) => void;
        const done = series.begin(2, () => answerLater((answer) => (answered = answer)), { replacing: true });
        await end('gen', 'stopped');
        await end('gen', 'failed');
        answered('gen');
        expect(await done).toBe('failed');
    });

    it('a replacing press: the new job\'s own end heard with its answer is the row\'s', async () => {
        const { series, deps, end, begins } = rig();
        let answered!: (node: string) => void;
        const done = series.begin(2, () => answerLater((answer) => (answered = answer)), { replacing: true });
        await end('gen', 'stopped');
        begins('gen');
        // A quick job: done in the same read as the answer, before the row heard the answer.
        await end('gen', 'done');
        answered('gen');
        await Promise.resolve();
        await Promise.resolve();
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('gen', 'done');
        expect(await done).toBe('done');
    });

    it('a press that replaces nothing keeps every end heard before its answer', async () => {
        const { series, end } = rig();
        let answered!: (node: string) => void;
        const done = series.begin(2, () => answerLater((answer) => (answered = answer)));
        // No job ran: an end before any begin is this press's (its job could not begin).
        await end('gen', 'failed');
        answered('gen');
        expect(await done).toBe('failed');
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
        const first = series.begin(4, async () => job('gen'));
        await Promise.resolve();
        const second = series.begin(2, async () => job('gen'));
        expect(await first).toBe('stopped');
        await Promise.resolve();
        await end('gen', 'done');
        expect(deps.another).toHaveBeenCalledTimes(1);
        await end('gen', 'done');
        expect(await second).toBe('done');
    });

    it('close lets go: nothing is heard after', async () => {
        const { series, deps, end, listening } = rig();
        const done = series.begin(4, async () => job('gen'));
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
