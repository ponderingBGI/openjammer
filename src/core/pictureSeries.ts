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
 *   more is asked. A press not answered yet when Stop comes (Make, before
 *   the row knows its node; a next take, whose press may still be on its way
 *   behind its edit, where a `cancel` now would overtake it) is stopped too,
 *   once it is answered: a Stop never leaves a job running.
 * - **A failure** ends the row: what failed stays said by the card's pill.
 * - **Each press is answered before its take is counted.** What a job's end
 *   says while the row's press waits for its answer (Make, before the row
 *   knows its node; a next take) is kept and read once the press is
 *   answered. A press answered by something kept (`making <node> kept`, or
 *   `done`: no job) is that take, done, at once: the row goes on to the next,
 *   whether the engine also said `done kept` before the answer or not, and
 *   the take is counted once.
 * - **A press that replaces a running job** (Enter with new words while it
 *   runs): the engine ends the job it replaces (`stopped`, or its own end
 *   just before), begins the new one, and only then answers the press. So of
 *   what was heard before the answer, what came before the new job began is
 *   the replaced job's, not the row's; with no beginning heard (the new job
 *   could not begin, or a kept result answered), only the first end is.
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
    /** Told when a node's job begins (`CoreJobs.onBegin`). */
    onBegin: (listener: (node: string) => void) => () => void;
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

/**
 * What Make came to: the node its job runs on, and whether something kept
 * answered it at once (no job runs: the take is done).
 */
export interface Asked {
    node: string;
    answered: boolean;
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

/** Of a row's press, heard before its answer: a job's end, or (null) a job begun. */
type Early = [node: string, end: JobEnd | null];

/** A press of the row not answered yet, and whether Stop came meanwhile. */
interface Asking {
    round: number;
    stopped: boolean;
}

export interface BeginOptions {
    /** Make replaces the job the node runs now (the engine ends it first). */
    replacing?: boolean;
}

export class TakeSeries {
    private readonly deps: SeriesDeps;
    private current: SeriesState = IDLE;
    private node: string | null = null;
    /** Ends, and jobs begun, heard while the row's press waited for its answer. */
    private early: Early[] = [];
    private off: (() => void) | null = null;
    /** The row's press on its way: Make, or a next take. */
    private asking: Asking | null = null;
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
     * Begin a row of `total` takes. `first` is Make: it resolves to what it
     * came to, or null when nothing was asked (then the row ends at once).
     */
    async begin(total: number, first: () => Promise<Asked | null>, { replacing = false }: BeginOptions = {}): Promise<SeriesEnd> {
        if (this.current.running) this.finish('stopped');
        const round = ++this.round;
        this.node = null;
        this.early = [];
        const ended = new Promise<SeriesEnd>((resolve) => (this.settle = resolve));
        this.set({ total: Math.max(1, Math.floor(total)), done: 0, running: true, ended: null });
        const offEnd = this.deps.onEnd((node, end) => this.heard(round, node, end));
        const offBegin = this.deps.onBegin((node) => this.began(round, node));
        this.off = () => {
            offEnd();
            offBegin();
        };
        const asking: Asking = (this.asking = { round, stopped: false });
        let made: Asked | null = null;
        try {
            made = await first();
        } catch {
            made = null;
        }
        const node = made?.node ?? null;
        this.answered(asking, made && !made.answered ? node : null);
        if (round !== this.round || !this.current.running) return ended;
        if (!node) {
            this.finish('none');
            return ended;
        }
        this.node = node;
        let early = this.heardMeanwhile(node);
        // Something kept answered: no job, so what was heard meanwhile is the replaced job's or this take's own.
        if (made!.answered) {
            this.took(round);
            return ended;
        }
        if (replacing) {
            // What came before the new job began is the replaced job's; with no beginning heard, its first end is.
            const begun = early.map(([, end]) => end).lastIndexOf(null);
            const first = early.findIndex(([, end]) => end !== null);
            early = begun >= 0 ? early.slice(begun + 1) : early.filter((_, at) => at !== first);
        }
        for (const [at, end] of early) if (end) this.heard(round, at, end);
        return ended;
    }

    /** Stop the row: the running job is stopped, and nothing more is asked. */
    stop(): void {
        if (!this.current.running) return;
        const node = this.node;
        // A press on its way is stopped once it is answered (`answered`).
        if (this.asking) this.asking.stopped = true;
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

    /**
     * A press of the row was answered (on `node`, or null when no job was
     * asked): stopped if Stop came meanwhile, unless a newer row runs now
     * (its own press replaced this one's job, and a cancel would stop it).
     */
    private answered(asking: Asking, node: string | null): void {
        if (this.asking === asking) this.asking = null;
        if (asking.stopped && node && (asking.round === this.round || !this.current.running)) void this.deps.cancel(node);
    }

    /** What was heard of `node` while the row's press waited for its answer, let go of. */
    private heardMeanwhile(node: string): Early[] {
        const early = this.early.filter(([at]) => at === node);
        this.early = [];
        return early;
    }

    private began(round: number, node: string): void {
        if (round === this.round && this.current.running && this.node === null) this.early.push([node, null]);
    }

    private heard(round: number, node: string, end: JobEnd): void {
        if (round !== this.round || !this.current.running) return;
        // Make waits for its answer: which node, and what its ends are, the answer says.
        // A next take's press waits for its answer: a `done` heard now may be the take kept, which the answer says too.
        if (this.node === null || (this.asking?.round === round && end === 'done')) {
            this.early.push([node, end]);
            return;
        }
        if (node === this.node) this.ended(round, end);
    }

    /** The row's job ended, as the engine said. */
    private ended(round: number, end: JobEnd): void {
        if (end === 'failed') return this.finish('failed');
        if (end === 'stopped') return this.finish('stopped');
        this.took(round);
    }

    /** A take is done: the row ends after the last, else the next is asked for. */
    private took(round: number): void {
        const node = this.node!;
        const done = this.current.done + 1;
        if (done >= this.current.total) {
            this.set({ ...this.current, done });
            return this.finish('done');
        }
        this.set({ ...this.current, done });
        const asking: Asking = (this.asking = { round, stopped: false });
        void this.deps.another(node).then(
            (asked) => {
                this.answered(asking, asked === true ? node : null);
                const meanwhile = this.heardMeanwhile(node);
                if (round !== this.round || !this.current.running) return;
                if (!asked) return this.finish('failed');
                // Answered from what was kept: the take is done, once, whatever end of it was said before the answer.
                if (asked === 'answered') return this.took(round);
                for (const [at, end] of meanwhile) if (end) this.heard(round, at, end);
            },
            () => {
                this.answered(asking, null);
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
