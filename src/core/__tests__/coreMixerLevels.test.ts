/**
 * The meters' source on a core session: which outputs there are, and which
 * tracks they meter, are read once for the ops of an edit (at `settled`),
 * and once for ops told together by anyone else, not once per op.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimelineLevelSource } from '../../components/Arrangement/timelineSignalLevels';
import { useArrangementStore } from '../../store/arrangementStore';
import type { Arrangement } from '../../song/types';
import type { CoreSession } from '../CoreSession';
import { attachCoreMixerLevels, MASTER_LEVEL } from '../coreMixer';
import { trackPatchLines } from '../coreSong';
import { applyOp, docFromLines, parseOp, type CoreDoc } from '../protocol';

const sources: Array<TimelineLevelSource | null> = [];
vi.mock('../../components/Arrangement/timelineSignalLevels', () => ({
    setTimelineLevelSource: (next: TimelineLevelSource | null) => sources.push(next),
}));

/** A session the test tells ops through, as the engine would. */
class ToldSession {
    patch: CoreDoc = docFromLines([]);
    private listeners = new Map<string, Set<(...args: unknown[]) => void>>();

    on(event: string, listener: (...args: unknown[]) => void): () => void {
        const set = this.listeners.get(event) ?? new Set();
        set.add(listener);
        this.listeners.set(event, set);
        return () => set.delete(listener);
    }

    emit(event: string, ...args: unknown[]): void {
        for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }

    op(line: string, echoOfEdit: boolean): void {
        const parsed = parseOp(line)!;
        applyOp(this.patch, parsed);
        this.emit('op', parsed, line, echoOfEdit);
    }

    listening(event: string): number {
        return this.listeners.get(event)?.size ?? 0;
    }
}

const tracks = (count: number): Arrangement => ({
    name: 'Many', tempoBpm: 120, ppq: 960, timeSignature: [4, 4],
    graph: { nodes: [], connections: [] },
    tracks: Array.from({ length: count }, (_, at) => ({ id: `t${at}`, ref: `t${at}`, name: `T${at}`, clips: [] })),
});

function listen(session: ToldSession): { delivered: Array<ReadonlyMap<string, number>>; stop: () => void } {
    const detach = attachCoreMixerLevels(session as unknown as CoreSession);
    const source = sources.at(-1)!;
    const delivered: Array<ReadonlyMap<string, number>> = [];
    const off = source((levels) => delivered.push(levels));
    return { delivered, stop: () => { off(); detach(); } };
}

afterEach(() => {
    useArrangementStore.getState().setArrangement(null);
    vi.useRealTimers();
});

describe('the meters on a core session', () => {
    it('reads the outputs once for an edit\'s ops, when it settles', () => {
        const arr = tracks(20);
        useArrangementStore.getState().setArrangement(arr);
        const session = new ToldSession();
        const { delivered, stop } = listen(session);
        const first = delivered.length;
        const made = trackPatchLines(useArrangementStore.getState().arrangement!, session.patch, new Set());
        expect(made.lines.length).toBeGreaterThan(100);
        for (const line of made.lines) session.op(line, true);
        // Not one reading per op.
        expect(delivered.length).toBe(first);
        session.emit('settled');
        expect(delivered.length).toBe(first + 1);
        const levels = delivered.at(-1)!;
        for (const track of arr.tracks) expect(levels.has(track.id!)).toBe(true);
        expect(levels.has(MASTER_LEVEL)).toBe(true);
        // A settled edit with no op of the patch reads nothing.
        session.emit('settled');
        expect(delivered.length).toBe(first + 1);
        stop();
        expect(session.listening('settled')).toBe(0);
        expect(session.listening('op')).toBe(0);
    });

    it('reads a long edit at least every so often while it goes on', () => {
        vi.useFakeTimers();
        useArrangementStore.getState().setArrangement(tracks(2));
        const session = new ToldSession();
        const { delivered, stop } = listen(session);
        const first = delivered.length;
        session.op('node t0-out audio.out', true);
        vi.advanceTimersByTime(249);
        expect(delivered.length).toBe(first);
        vi.advanceTimersByTime(1);
        expect(delivered.length).toBe(first + 1);
        // The edit then settles with nothing new: nothing more.
        session.emit('settled');
        expect(delivered.length).toBe(first + 1);
        stop();
    });

    it('reads ops told together by another client once, in a microtask', async () => {
        useArrangementStore.getState().setArrangement(tracks(1));
        const session = new ToldSession();
        const { delivered, stop } = listen(session);
        const first = delivered.length;
        session.op('node t0 timeline.track', false);
        session.op('node t0-out audio.out', false);
        session.op('wire t0.gain -> t0-out.volume', false);
        // A set does not change which outputs there are.
        session.op('set t0-out.volume 0.5', false);
        expect(delivered.length).toBe(first);
        await Promise.resolve();
        expect(delivered.length).toBe(first + 1);
        expect(delivered.at(-1)!.has('t0')).toBe(true);
        session.op('set t0-out.volume 0.25', false);
        await Promise.resolve();
        expect(delivered.length).toBe(first + 1);
        stop();
    });
});
