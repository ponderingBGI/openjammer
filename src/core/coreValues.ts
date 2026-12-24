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
 *
 * What a hand does on a device is no picture: {@link CoreValueHub.heed} gives each
 * line as it comes, also while the page draws slowly or not at all, so that the
 * song has the whole of a movement.
 *
 * What a hand on the screen turns goes to the engine and comes back a moment
 * later, with older words before it. A dial that took one of those would turn on
 * from there, and lose what the hand did since. So {@link CoreValueHub.turned}
 * says where the hand has it, and the engine is heard again once the hand
 * rests ({@link HAND_RESTS_MS}).
 */

import { nextLive } from '../motion/live';
import type { CoreSession } from './CoreSession';
import { formatNumber } from './protocol';

/** Schedules one call, before the next paint. Defaults to the clock of what moves with the sound (`motion/live.ts`). */
type FrameScheduler = (flush: () => void) => void;

/** What the hub has done, for the cost to be measured. */
interface CoreValueStats {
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

const NOTHING: Listener = () => {};

const defaultScheduler: FrameScheduler = (flush) => {
    if (typeof requestAnimationFrame === 'function') nextLive(() => flush());
    else setTimeout(flush, 16);
};

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** The first wait before a refused watch is asked again; each next one waits twice as long. */
export const WATCH_RETRY_MS = 50;
/** How many times a refused watch is asked again (about 6 s of waits in all) before it is left refused. */
export const WATCH_RETRIES = 7;

/** How long after a hand's last turn the engine's word on it is waited for. */
export const HAND_RESTS_MS = 300;

export class CoreValueHub {
    private readonly listeners = new Map<string, Set<Listener>>();
    /** Those of them that heed each line, by output. */
    private readonly heeders = new Map<string, Set<Listener>>();
    private readonly changed = new Set<string>();
    private readonly leaving = new Set<string>();
    private scheduled = false;
    private detached = false;
    /** The waits before refused watches are asked again, by output. */
    private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
    /** What a hand has outputs at, until it rests. */
    private readonly inHand = new Map<string, { said: string; rests: ReturnType<typeof setTimeout> }>();
    private readonly off: () => void;
    readonly stats: CoreValueStats = { lines: 0, flushes: 0, delivered: 0, flushMs: 0, maxFlushMs: 0 };

    private readonly session: Pick<CoreSession, 'on' | 'watch' | 'unwatch' | 'values'>;
    private readonly schedule: FrameScheduler;

    constructor(session: Pick<CoreSession, 'on' | 'watch' | 'unwatch' | 'values'>, schedule: FrameScheduler = defaultScheduler) {
        this.session = session;
        this.schedule = schedule;
        this.off = session.on('value', (ref) => {
            this.stats.lines++;
            if (!this.listeners.has(ref) || this.inHand.has(ref)) return;
            this.tell(this.heeders, ref);
            this.changed.add(ref);
            this.wake();
        });
    }

    /** Where a hand has an output, else the newest value the engine said for it, as text. */
    get(ref: string): string | undefined {
        return this.inHand.get(ref)?.said ?? this.session.values.get(ref);
    }

    /**
     * A hand on the screen has what an output gives at `value`: its listeners hear so at once.
     * `going` says whether the edit that tells the engine is still on its way, where it is one.
     */
    turned(ref: string, value: number, going: () => boolean = () => false): void {
        clearTimeout(this.inHand.get(ref)?.rests);
        this.inHand.set(ref, { said: formatNumber(value), rests: this.rests(ref, going) });
        this.changed.delete(ref);
        this.tell(this.heeders, ref);
        this.tell(this.listeners, ref);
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

    /** Hear each line of an output as it comes, whatever the page draws. */
    heed(ref: string, listener: Listener): () => void {
        const off = this.subscribe(ref, NOTHING);
        const set = this.heeders.get(ref) ?? new Set();
        this.heeders.set(ref, set.add(listener));
        return () => {
            if (set.delete(listener) && !set.size && this.heeders.get(ref) === set) this.heeders.delete(ref);
            off();
        };
    }

    /** Stop listening to the session. */
    detach(): void {
        this.detached = true;
        this.off();
        this.listeners.clear();
        this.heeders.clear();
        this.changed.clear();
        for (const timer of this.retries.values()) clearTimeout(timer);
        this.retries.clear();
        for (const { rests } of this.inHand.values()) clearTimeout(rests);
        this.inHand.clear();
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

    /** Wait until the hand rests; after an edit that took longer, once more for the engine's word on it. */
    private rests(ref: string, going: () => boolean, went = false): ReturnType<typeof setTimeout> {
        return setTimeout(() => {
            const goes = going();
            if (goes || went) this.inHand.get(ref)!.rests = this.rests(ref, going, goes);
            else this.rested(ref);
        }, HAND_RESTS_MS);
    }

    /** The hand rests: the engine's word counts again, and is told where it is another. */
    private rested(ref: string): void {
        const said = Number(this.get(ref));
        this.inHand.delete(ref);
        // The engine's numbers are single precision.
        if (Math.fround(Number(this.get(ref))) === Math.fround(said)) return;
        this.tell(this.heeders, ref);
        this.changed.add(ref);
        this.wake();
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
        for (const ref of refs) this.tell(this.listeners, ref);
        const took = now() - started;
        this.stats.flushes++;
        this.stats.flushMs += took;
        this.stats.maxFlushMs = Math.max(this.stats.maxFlushMs, took);
    }

    private tell(who: ReadonlyMap<string, ReadonlySet<Listener>>, ref: string): void {
        const value = this.get(ref);
        for (const listener of who.get(ref) ?? []) {
            this.stats.delivered++;
            try {
                listener(value);
            } catch (error) {
                console.error('[CoreValueHub] listener failed', error);
            }
        }
    }
}
