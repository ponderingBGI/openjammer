/**
 * A row of takes: Make pressed with "how many" above one makes that many
 * takes of the same words, one after another. The first is Make itself; each
 * next one is asked for (the `take` input moved on, `usePictureMaker`'s
 * `another`) when the engine says the one before is done. Takes differ only
 * by `take`, so each is a new picture.
 *
 * - **Only from the press.** Nothing here runs a job by itself: a row starts
 *   from Make, and each next take follows a `done` of the row's own node and
 *   is pressed (`make <node>`) like Make, never left to run by itself.
 * - **Stop** ends the row: the job running is stopped (`cancel`) and nothing
 *   more is asked.
 * - **A failure** ends the row: what failed stays said by the card's pill.
 * - A job's end heard before the row knows its node (Make made the node) is
 *   kept and read once it does.
 *
 * No React: `StudioSurface` holds one per screen and draws {@link SeriesState}.
 */

import type { JobEnd } from './coreJobs';

/** How a row ended: all made, stopped, failed, or nothing was asked. */
export type SeriesEnd = 'done' | 'stopped' | 'failed' | 'none';

export interface SeriesState {
    /** How many takes the row makes. */
    total: number;
    /** How many of them are done. */
    done: number;
    /** Whether the row is still making. */
    running: boolean;
    /** How it ended, once it has. */
    ended: SeriesEnd | null;
}

export interface SeriesDeps {
    /** Told when a node's job ends (`CoreJobs.onEnd`). */
    onEnd: (listener: (node: string, end: JobEnd) => void) => () => void;
    /**
     * Ask for the next take of the node, pressed; resolves to whether the
     * engine took it, or `'answered'` when something kept answered it at once
     * (no job, so no end will be heard: it counts as done).
     */
    another: (node: string) => Promise<boolean | 'answered'>;
    /** Stop the node's job (`cancel <node>`). */
    cancel: (node: string) => Promise<unknown>;
    /** Told every change of the row. */
    changed?: (state: SeriesState) => void;
}

/** The counts "how many" offers. */
export const SERIES_COUNTS: readonly number[] = [1, 2, 4];

/** The next count after `count` (ArrowUp, a click), back to 1 after the last. */
export function nextCount(count: number, by = 1): number {
    const at = SERIES_COUNTS.indexOf(count);
    const next = (at < 0 ? 0 : at) + by;
    return SERIES_COUNTS[Math.max(0, Math.min(SERIES_COUNTS.length - 1, next))]!;
}

const IDLE: SeriesState = { total: 0, done: 0, running: false, ended: null };

export class TakeSeries {
    private readonly deps: SeriesDeps;
    private current: SeriesState = IDLE;
    private node: string | null = null;
    /** Ends heard before the row knew its node. */
    private early: Array<[string, JobEnd]> = [];
    private off: (() => void) | null = null;
    /** Which row this is: a row ended and another begun ignores what the first asked for. */
    private round = 0;
    /** Resolves the promise `begin` gave, when the row ends. */
    private settle: ((end: SeriesEnd) => void) | null = null;

    constructor(deps: SeriesDeps) {
        this.deps = deps;
    }

    get state(): SeriesState {
        return this.current;
    }

    /**
     * Begin a row of `total` takes. `first` is Make: it resolves to the node the
     * first job runs on, or null when nothing was asked (then the row ends at once).
     */
    async begin(total: number, first: () => Promise<string | null>): Promise<SeriesEnd> {
        if (this.current.running) this.finish('stopped');
        const round = ++this.round;
        this.node = null;
        this.early = [];
        const ended = new Promise<SeriesEnd>((resolve) => (this.settle = resolve));
        this.set({ total: Math.max(1, Math.floor(total)), done: 0, running: true, ended: null });
        this.off = this.deps.onEnd((node, end) => this.heard(round, node, end));
        let node: string | null = null;
        try {
            node = await first();
        } catch {
            node = null;
        }
        if (round !== this.round || !this.current.running) return ended;
        if (!node) {
            this.finish('none');
            return ended;
        }
        this.node = node;
        const early = this.early;
        this.early = [];
        for (const [at, end] of early) this.heard(round, at, end);
        return ended;
    }

    /** Stop the row: the running job is stopped, and nothing more is asked. */
    stop(): void {
        if (!this.current.running) return;
        const node = this.node;
        this.finish('stopped');
        if (node) void this.deps.cancel(node);
    }

    /** Let go of the board (the screen went). */
    close(): void {
        this.round++;
        this.off?.();
        this.off = null;
        this.settle?.('stopped');
        this.settle = null;
        this.current = IDLE;
    }

    private heard(round: number, node: string, end: JobEnd): void {
        if (round !== this.round || !this.current.running) return;
        if (this.node === null) {
            this.early.push([node, end]);
            return;
        }
        if (node !== this.node) return;
        if (end === 'failed') return this.finish('failed');
        if (end === 'stopped') return this.finish('stopped');
        const done = this.current.done + 1;
        if (done >= this.current.total) {
            this.set({ ...this.current, done });
            return this.finish('done');
        }
        this.set({ ...this.current, done });
        void this.deps.another(node).then(
            (asked) => {
                if (round !== this.round || !this.current.running) return;
                if (!asked) this.finish('failed');
                else if (asked === 'answered') this.heard(round, node, 'done');
            },
            () => {
                if (round === this.round && this.current.running) this.finish('failed');
            },
        );
    }

    private finish(ended: SeriesEnd): void {
        this.off?.();
        this.off = null;
        this.set({ ...this.current, running: false, ended });
        const settle = this.settle;
        this.settle = null;
        settle?.(ended);
    }

    private set(state: SeriesState): void {
        this.current = state;
        this.deps.changed?.(state);
    }
}
