/**
 * Live output values for faces: one place that watches the outputs faces show,
 * and hands what the engine says to them at most once per animation frame.
 *
 * The engine reports a watched output at most 30 times a second, one `value`
 * line each. A patch with a hundred meters is three thousand lines a second; a
 * React render per line would put the canvas on that path. So a line only marks
 * its output as changed, and ONE frame callback delivers the newest value of
 * every changed output, to imperative listeners (a {@link Meter}'s `setSignal`)
 * and to `useSyncExternalStore` readers alike. An output is watched while
 * something listens to it, and unwatched once nothing has for a frame.
 *
 * A watch the engine refuses while something still listens is asked again a
 * few times, a moment later each time ({@link WATCH_RETRY_MS}): an output of a
 * node just made is in the patch before it runs (a page's engine runs it from
 * its next block), and a face that showed it at once would otherwise never
 * hear it.
 */

import type { CoreSession } from './CoreSession';

/** Schedules one call, before the next paint. Defaults to `requestAnimationFrame`. */
export type FrameScheduler = (flush: () => void) => void;

/** What the hub has done, for the cost to be measured. */
export interface CoreValueStats {
    /** `value` lines heard. */
    lines: number;
    /** Frames that delivered something. */
    flushes: number;
    /** Listener calls made. */
    delivered: number;
    /** Time spent delivering, in ms, all frames together. */
    flushMs: number;
    /** The longest single frame's delivery, in ms. */
    maxFlushMs: number;
}

type Listener = (value: string | undefined) => void;

const defaultScheduler: FrameScheduler = (flush) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => flush());
    else setTimeout(flush, 16);
};

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** The first wait before a refused watch is asked again; each next one waits twice as long. */
export const WATCH_RETRY_MS = 50;
/** How many times a refused watch is asked again (about 6 s of waits in all) before it is left refused. */
export const WATCH_RETRIES = 7;

export class CoreValueHub {
    private readonly listeners = new Map<string, Set<Listener>>();
    private readonly changed = new Set<string>();
    private readonly leaving = new Set<string>();
    private scheduled = false;
    private detached = false;
    /** The waits before refused watches are asked again, by output. */
    private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly off: () => void;
    readonly stats: CoreValueStats = { lines: 0, flushes: 0, delivered: 0, flushMs: 0, maxFlushMs: 0 };

    private readonly session: Pick<CoreSession, 'on' | 'watch' | 'unwatch' | 'values'>;
    private readonly schedule: FrameScheduler;

    constructor(session: Pick<CoreSession, 'on' | 'watch' | 'unwatch' | 'values'>, schedule: FrameScheduler = defaultScheduler) {
        this.session = session;
        this.schedule = schedule;
        this.off = session.on('value', (ref) => {
            this.stats.lines++;
            if (!this.listeners.has(ref)) return;
            this.changed.add(ref);
            this.wake();
        });
    }

    /** The newest value the engine said for an output, as text. */
    get(ref: string): string | undefined {
        return this.session.values.get(ref);
    }

    /** Whether something listens to an output now, so that {@link get} is what it holds. */
    listening(ref: string): boolean {
        return this.listeners.has(ref);
    }

    /** Listen to an output. Its listener is called at most once a frame, with the newest value. */
    subscribe(ref: string, listener: Listener): () => void {
        let set = this.listeners.get(ref);
        if (!set) {
            set = new Set();
            this.listeners.set(ref, set);
            if (!this.leaving.delete(ref)) this.watch(ref, 0);
        }
        set.add(listener);
        return () => {
            const current = this.listeners.get(ref);
            if (!current?.delete(listener) || current.size) return;
            this.listeners.delete(ref);
            // A face that remounts in the same frame keeps the watch.
            this.leaving.add(ref);
            this.wake();
        };
    }

    /** Stop listening to the session. */
    detach(): void {
        this.detached = true;
        this.off();
        this.listeners.clear();
        this.changed.clear();
        for (const timer of this.retries.values()) clearTimeout(timer);
        this.retries.clear();
    }

    /** Ask the engine to watch `ref`; refused while it is still listened to, ask again later (`tries` asked before). */
    private watch(ref: string, tries: number): void {
        void Promise.resolve(this.session.watch(ref)).then((answer) => {
            if (!answer || answer.ok || answer.gone || tries >= WATCH_RETRIES || this.detached || !this.listeners.has(ref) || this.retries.has(ref)) return;
            this.retries.set(ref, setTimeout(() => {
                this.retries.delete(ref);
                if (!this.detached && this.listeners.has(ref)) this.watch(ref, tries + 1);
            }, WATCH_RETRY_MS * 2 ** tries));
        });
    }

    private wake(): void {
        if (this.scheduled) return;
        this.scheduled = true;
        this.schedule(() => this.flush());
    }

    /** Deliver every changed output once. Public for tests that drive frames by hand. */
    flush(): void {
        this.scheduled = false;
        for (const ref of this.leaving) if (!this.listeners.has(ref)) void this.session.unwatch(ref);
        this.leaving.clear();
        if (!this.changed.size) return;
        const started = now();
        const refs = [...this.changed];
        this.changed.clear();
        for (const ref of refs) {
            const value = this.get(ref);
            for (const listener of this.listeners.get(ref) ?? []) {
                this.stats.delivered++;
                try {
                    listener(value);
                } catch (error) {
                    console.error('[CoreValueHub] listener failed', error);
                }
            }
        }
        const took = now() - started;
        this.stats.flushes++;
        this.stats.flushMs += took;
        this.stats.maxFlushMs = Math.max(this.stats.maxFlushMs, took);
    }
}
