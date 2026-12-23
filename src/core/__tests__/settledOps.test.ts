/** Work that follows the patch, done once for many ops: at `settled` for an edit's echoes, in a microtask for others. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { SETTLED_OPS_EVERY_MS, settledOps } from '../settledOps';

function session(): { on: CoreSession['on']; settle: () => void; listening: () => number } {
    const settled = new Set<() => void>();
    return {
        on: ((event: string, listener: () => void) => {
            expect(event).toBe('settled');
            settled.add(listener);
            return () => settled.delete(listener);
        }) as CoreSession['on'],
        settle: () => { for (const listener of settled) listener(); },
        listening: () => settled.size,
    };
}

afterEach(() => vi.useRealTimers());

describe('settledOps', () => {
    it('does the work once for an edit\'s echoes, when it settles', () => {
        const told = session();
        const work = vi.fn();
        const ops = settledOps(told, work);
        for (let at = 0; at < 1000; at++) ops.op(true);
        expect(work).not.toHaveBeenCalled();
        told.settle();
        expect(work).toHaveBeenCalledTimes(1);
        told.settle();
        expect(work).toHaveBeenCalledTimes(1);
    });

    it('does it at least every so often while a long edit goes on', () => {
        vi.useFakeTimers();
        const told = session();
        const work = vi.fn();
        const ops = settledOps(told, work);
        ops.op(true);
        vi.advanceTimersByTime(SETTLED_OPS_EVERY_MS - 1);
        ops.op(true);
        expect(work).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(work).toHaveBeenCalledTimes(1);
        ops.op(true);
        told.settle();
        expect(work).toHaveBeenCalledTimes(2);
        // The timer of the edit went with its settling.
        vi.advanceTimersByTime(SETTLED_OPS_EVERY_MS * 2);
        expect(work).toHaveBeenCalledTimes(2);
    });

    it('does it once in a microtask for ops that are not an edit\'s echoes', async () => {
        const told = session();
        const work = vi.fn();
        const ops = settledOps(told, work);
        ops.op(false);
        ops.op(false);
        ops.op(true);
        expect(work).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(work).toHaveBeenCalledTimes(1);
        // The echo was followed with them: the edit settling has nothing left to do.
        told.settle();
        expect(work).toHaveBeenCalledTimes(1);
    });

    it('does nothing once stopped, and stops hearing the session', async () => {
        vi.useFakeTimers();
        const told = session();
        const work = vi.fn();
        const ops = settledOps(told, work);
        ops.op(true);
        ops.op(false);
        ops.stop();
        expect(told.listening()).toBe(0);
        await Promise.resolve();
        vi.advanceTimersByTime(SETTLED_OPS_EVERY_MS);
        ops.op(false);
        await Promise.resolve();
        expect(work).not.toHaveBeenCalled();
    });

    it('flushes what is due at once', () => {
        const told = session();
        const work = vi.fn();
        const ops = settledOps(told, work);
        ops.flush();
        expect(work).not.toHaveBeenCalled();
        ops.op(true);
        ops.flush();
        expect(work).toHaveBeenCalledTimes(1);
    });
});
