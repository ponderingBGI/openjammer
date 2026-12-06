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

export class CoreValueHub {
    private readonly listeners = new Map<string, Set<Listener>>();
    private readonly changed = new Set<string>();
    private readonly leaving = new Set<string>();
    private scheduled = false;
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

    /** Listen to an output. Its listener is called at most once a frame, with the newest value. */
    subscribe(ref: string, listener: Listener): () => void {
        let set = this.listeners.get(ref);
        if (!set) {
            set = new Set();
            this.listeners.set(ref, set);
            if (!this.leaving.delete(ref)) void this.session.watch(ref);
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
        this.off();
        this.listeners.clear();
        this.changed.clear();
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
