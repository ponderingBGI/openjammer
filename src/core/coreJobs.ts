/**
 * The jobs a served patch's workers run, as the engine says them
 * (`core/README.md`): `job <node> waiting|started|progress <n> [<word>]|done
 * ran|kept <s>|failed "<why>"|stopped` to every client, and `jobs` for one
 * that comes in while they run (`running <node> <n> [<word>]`, `waiting
 * <node>`). A node's job is stopped with `cancel <node>`.
 *
 * **Pressed.** A kind that costs a run (`costs attempt`) runs in a served
 * patch only when a person presses: `make <node>` ({@link CoreJobs.make}).
 * Until then a node whose inputs no kept result answers says `job <node>
 * waiting press` (`jobs`: `waiting <node> press`) and keeps its picture.
 * That is a resting state, not a job: {@link CoreJobs.waitsForPress} says it,
 * and the node has no {@link Job}.
 *
 * **Which engine.** An engine that runs jobs beside the patch knows `jobs`;
 * an older one, which holds everything while a job runs and says no `job`
 * news, refuses it. {@link CoreJobs.live} says which (null until known): a
 * face reads a job from here on the first, and keeps inferring one from slow
 * answers on the second (`corePictureFeed.ts`).
 *
 * One board a session, made on first use ({@link jobsOf}); asked again after
 * every reconnect or reload.
 */

import type { CoreAnswer, CoreSession } from './CoreSession';
import { unquoteText } from './protocol';

/** One line of `job` news, the node taken off. */
export type JobNews =
    /**
     * Waiting, and for what (the engine's `job <node> waiting [missing|press]`):
     * `worker`, its kind's worker is busy with another node's job and it runs
     * next; `missing`, the bytes of a blob it is made from are not here (no
     * worker asked yet); `press`, its kind costs a run and nothing kept
     * answers its inputs, so it waits for `make <node>` (a resting state, not
     * a job).
     */
    | { what: 'waiting'; waits: JobWaits }
    | { what: 'started' }
    | { what: 'progress'; amount: number; word: string | null }
    | { what: 'done'; kept: boolean; seconds: number }
    | { what: 'failed'; reason: string }
    | { what: 'stopped' };

/** What a waiting node waits for: its worker, missing bytes, or a press. */
export type JobWaits = 'worker' | 'missing' | 'press';

/** How a job ended. */
export type JobEnd = 'done' | 'failed' | 'stopped';

/** Read what follows `job ` (`gen progress 0.500 making`): the node and its news, or null. */
export function parseJobNews(rest: string): { node: string; news: JobNews } | null {
    const [node, what, ...more] = rest.split(' ');
    if (!node || !what) return null;
    switch (what) {
        case 'waiting':
            return { node, news: { what, waits: more[0] === 'missing' || more[0] === 'press' ? more[0] : 'worker' } };
        case 'started':
        case 'stopped':
            return { node, news: { what } };
        case 'progress': {
            const amount = Number(more[0]);
            if (!Number.isFinite(amount)) return null;
            return { node, news: { what, amount: Math.min(1, Math.max(0, amount)), word: more[1] || null } };
        }
        case 'done':
            return { node, news: { what, kept: more[0] === 'kept', seconds: Number(more[1]) || 0 } };
        case 'failed':
            return { node, news: { what, reason: more.length ? unquoteText(more.join(' ')) : '' } };
        default:
            return null;
    }
}

/** A job a node has now. */
export interface Job {
    /** Waiting for its kind's worker, busy with another node's job; or running. */
    phase: 'waiting' | 'running';
    /** Since when (`performance.now()`) it is in this phase, as this page heard it. */
    since: number;
    /** How far, 0 to 1. */
    amount: number;
    /** The worker's word for what it does now (`asking`, `making`), if it said one. */
    word: string | null;
}

/**
 * What a press came to (`making <node> <what>`): a job `started`, it is
 * `waiting` for its worker or `waiting missing` for bytes, a `kept` result
 * answered, a job for these inputs is `running` already, the picture is
 * `done` for them already, or the inputs changed first (`waiting press`).
 * `refused` when the engine took no press (no such job, not allowed, or an
 * engine from before presses); `gone` without a connection.
 */
export type MakeOutcome = 'started' | 'waiting' | 'waiting missing' | 'kept' | 'running' | 'done' | 'waiting press' | 'failed' | 'stopped' | 'refused' | 'gone';

/** What the board needs of a session. */
export type JobsSession = Pick<CoreSession, 'request' | 'on'>;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class CoreJobs {
    private readonly session: JobsSession;
    private readonly jobs = new Map<string, Job>();
    /** The nodes that wait for a press. */
    private readonly held = new Set<string>();
    private readonly listeners = new Set<() => void>();
    private readonly ends = new Set<(node: string, end: JobEnd) => void>();
    private readonly offs: Array<() => void> = [];
    private state: { live: boolean | null; version: number } = { live: null, version: 0 };

    constructor(session: JobsSession) {
        this.session = session;
        this.offs.push(session.on('job', (node, news) => this.hear(node, news)));
        this.offs.push(session.on('loaded', () => void this.ask()));
        void this.ask();
    }

    /** Whether the engine runs jobs beside the patch and says so; null until known. */
    get live(): boolean | null {
        return this.state.live;
    }

    /** Changes with every change of the board, for `useSyncExternalStore`. */
    get version(): number {
        return this.state.version;
    }

    /** The job a node has now, or null. */
    get(node: string): Job | null {
        return this.jobs.get(node) ?? null;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Told when a node's job ends: done, failed, or stopped. */
    onEnd(listener: (node: string, end: JobEnd) => void): () => void {
        this.ends.add(listener);
        return () => this.ends.delete(listener);
    }

    /** Whether a node waits for a press: its inputs changed, and nothing kept answers them. */
    waitsForPress(node: string): boolean {
        return this.held.has(node);
    }

    /** Press a node (`make <node>`): its job runs for the inputs it has once every edit asked before is in. */
    async make(node: string): Promise<{ outcome: MakeOutcome; answer: CoreAnswer }> {
        const answer = await this.session.request(`make ${node}`);
        if (answer.gone) return { outcome: 'gone', answer };
        if (!answer.ok) return { outcome: 'refused', answer };
        const making = answer.lines.find((line) => line.head === 'making');
        const said = making?.rest.split(' ').slice(1).join(' ') ?? '';
        const known: readonly MakeOutcome[] = ['started', 'waiting', 'waiting missing', 'kept', 'running', 'done', 'waiting press', 'failed', 'stopped'];
        return { outcome: known.includes(said as MakeOutcome) ? (said as MakeOutcome) : 'started', answer };
    }

    /** Stop a node's job, or take it out of the line (`cancel <node>`). */
    cancel(node: string): Promise<CoreAnswer> {
        return this.session.request(`cancel ${node}`);
    }

    close(): void {
        this.offs.forEach((off) => off());
        this.listeners.clear();
        this.ends.clear();
    }

    private changed(live = this.state.live): void {
        this.state = { live, version: this.state.version + 1 };
        for (const listener of this.listeners) listener();
    }

    /** Ask what runs now: the answer also says whether this engine knows jobs at all. */
    private async ask(): Promise<void> {
        const answer = await this.session.request('jobs');
        if (answer.gone) return;
        if (!answer.ok) {
            // An engine from before jobs ran beside the patch: it says no news.
            this.jobs.clear();
            this.changed(false);
            return;
        }
        const at = now();
        const heard = new Map<string, Job>();
        this.held.clear();
        for (const line of answer.lines) {
            const [node, amount, word] = line.rest.split(' ');
            if (!node) continue;
            const was = this.jobs.get(node);
            if (line.head === 'waiting' && amount === 'press') {
                this.held.add(node);
            } else if (line.head === 'waiting') {
                heard.set(node, { phase: 'waiting', since: was?.phase === 'waiting' ? was.since : at, amount: 0, word: null });
            } else if (line.head === 'running') {
                heard.set(node, { phase: 'running', since: was?.phase === 'running' ? was.since : at, amount: Number(amount) || 0, word: word || null });
            }
        }
        this.jobs.clear();
        for (const [node, job] of heard) this.jobs.set(node, job);
        this.changed(true);
    }

    private hear(node: string, news: JobNews): void {
        const at = now();
        const was = this.jobs.get(node);
        const press = news.what === 'waiting' && news.waits === 'press';
        if (press) this.held.add(node);
        else this.held.delete(node);
        switch (news.what) {
            case 'waiting':
                // Waiting for a press is a resting state, not a job: whatever it waited for, it waits for a person now.
                if (press) this.jobs.delete(node);
                else this.jobs.set(node, { phase: 'waiting', since: at, amount: 0, word: null });
                break;
            case 'started':
                this.jobs.set(node, { phase: 'running', since: at, amount: 0, word: null });
                break;
            case 'progress':
                this.jobs.set(node, {
                    phase: 'running',
                    since: was?.phase === 'running' ? was.since : at,
                    amount: news.amount,
                    word: news.word,
                });
                break;
            default:
                this.jobs.delete(node);
        }
        this.changed(true);
        if (news.what === 'done' || news.what === 'failed' || news.what === 'stopped') {
            for (const end of this.ends) end(node, news.what);
        }
    }
}

const boards = new WeakMap<object, CoreJobs>();

/** The job board of a session, made on first use. */
export function jobsOf(session: JobsSession): CoreJobs {
    let board = boards.get(session);
    if (!board) boards.set(session, (board = new CoreJobs(session)));
    return board;
}

/** Forget a session's board (tests). */
export function _forgetJobsForTests(session: object): void {
    boards.get(session)?.close();
    boards.delete(session);
}
