/**
 * Keeping a picture output fresh on screen: the bytes are asked for with
 * `pixels <node.port> <side>` when something says they may have changed, not
 * on a blind timer.
 *
 * What says so, from the protocol (`core/README.md`):
 * - a watched picture output says `picture WxH` when its size changes;
 * - an op on the node or on any node upstream of it (a job is a function of
 *   its inputs, so its picture changes only through them);
 * - a job's `busy` going back to 0, for an engine that runs jobs beside the
 *   patch (today's engine holds everything while a job runs, so `busy` reads
 *   0 whenever it can be read).
 *
 * A picture whose size stays the same and whose inputs change without an op
 * (a colour that follows an LFO) has nothing to say it changed: for those the
 * caller asks again while the picture is on screen, seldom while it stands
 * still and often while it moves (`useCorePicture.ts`). An engine in this
 * page is not asked at all: it says each new picture ({@link PictureSource}).
 *
 * **A job running.** While a job runs, today's engine answers no request. A
 * job runs only when its inputs change, so a request asked *after such a
 * change* ({@link PictureFeed.settle}) that is not answered within a moment
 * means a job holds the engine: {@link FeedState.waitingSince} says since
 * when, and the card shows its wash from it. Any other request (a poll, a
 * size change) never says so: a slow answer is not a job. After an edit, {@link PictureFeed.settle} asks
 * twice when the first answer is the old picture: the edit's `ok` comes before
 * the block that runs the job, so a request heard in that same pass would read
 * the picture from before; the second is heard after it.
 *
 * The last pictures shown are kept for the session ({@link KEPT_PICTURES},
 * least recently used forgotten first), so a card that comes back on screen
 * shows its picture at once, and a node whose job failed (which empties its
 * output) keeps showing its last picture. A poll asks for a tiny picture first
 * and fetches the full one only when that changed.
 */

import type { CoreSession } from './CoreSession';
import { parsePixels, type CorePicture } from './corePictures';

/** A picture as it came, or `empty` for an output that holds none. */
export type ShownPicture = CorePicture | 'empty';

/**
 * An engine in this page says itself when a picture changed: `hear` gets the
 * one there is and each new one, until what is returned is called.
 */
export interface PictureSource {
    follow(ref: string, side: number, hear: (picture: ShownPicture) => void): () => void;
}

/** What a feed needs of the session. */
type FeedSession = Pick<CoreSession, 'request'> & { pictures?: PictureSource };

export interface FeedState {
    /** The last picture the output held, kept through an empty one. */
    picture: CorePicture | null;
    /** What the output held at the last answer: a picture, nothing (never made, or a failed job), or not asked yet. */
    holds: 'picture' | 'empty' | 'unknown';
    /** Since when (`performance.now()`) a request asked after a change of the inputs has been waiting for its answer, or null. */
    waitingSince: number | null;
    /** Counts the pictures shown, so a new one can be told from a refresh that changed nothing. */
    version: number;
}

/** How many pictures a session keeps for faces that come back (each up to 1.6 MB). */
export const KEPT_PICTURES = 12;

const kept = new WeakMap<object, Map<string, CorePicture>>();

function keptFor(session: object): Map<string, CorePicture> {
    let found = kept.get(session);
    if (!found) kept.set(session, (found = new Map()));
    return found;
}

/** A kept picture, now the most recently used. */
function takeKept(session: object, key: string): CorePicture | null {
    const pictures = keptFor(session);
    const picture = pictures.get(key);
    if (!picture) return null;
    pictures.delete(key);
    pictures.set(key, picture);
    return picture;
}

/** Keep a picture, forgetting the least recently used beyond {@link KEPT_PICTURES}. */
function keep(session: object, key: string, picture: CorePicture | null): void {
    const pictures = keptFor(session);
    pictures.delete(key);
    if (!picture) return;
    pictures.set(key, picture);
    while (pictures.size > KEPT_PICTURES) pictures.delete(pictures.keys().next().value!);
}

/** Forget every picture kept for a session (a reconnect, a reload: they may be another patch's). */
export function forgetPictures(session: object): void {
    kept.delete(session);
}

/** How long `settle` waits before asking a second time. */
export const SETTLE_AGAIN_MS = 150;

/** The side of the small picture a poll asks for first: the full one only when it changed. */
export const PROBE_SIDE = 16;

/** The outcome of one `pixels` request. */
export type Fetched = 'changed' | 'same' | 'empty' | 'gone';

/** What a refresh is for. */
interface RefreshOptions {
    /**
     * Asked because the job's inputs changed: while it waits, it says so in
     * {@link FeedState.waitingSince} (a job holding the engine). A refresh asked
     * for any other reason never does, so a slow answer is not taken for a job.
     */
    watch?: boolean;
    /** A poll: ask for a {@link PROBE_SIDE} picture first, and the full one only when it changed. */
    probe?: boolean;
    /** After a reconnect or a reload: an empty answer empties the frame, rather than keeping the last picture. */
    fresh?: boolean;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class PictureFeed {
    private state: FeedState;
    private readonly listeners = new Set<() => void>();
    private chain: Promise<unknown> = Promise.resolve();
    /** A request asked for and not started yet: refreshes asked meanwhile share it. */
    private next: { done: Promise<Fetched>; options: RefreshOptions } | null = null;
    /** A settle on its way: another asked meanwhile shares it. */
    private settling: Promise<Fetched> | null = null;
    /** The fingerprint of the last probe, to tell whether the full picture changed. */
    private probed: string | null = null;
    private closed = false;
    /** The engine says each new picture: an answer asked for would come after a newer one. */
    private following = false;

    private readonly session: FeedSession;
    readonly ref: string;
    readonly side: number;
    private readonly key: string;

    constructor(session: FeedSession, ref: string, side: number) {
        this.session = session;
        this.ref = ref;
        this.side = side;
        this.key = `${ref} ${side}`;
        const picture = takeKept(session, this.key);
        this.state = { picture, holds: 'unknown', waitingSince: null, version: picture ? 1 : 0 };
    }

    get(): FeedState {
        return this.state;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Stop: answers still on their way change nothing. */
    close(): void {
        this.closed = true;
        this.listeners.clear();
    }

    private set(next: Partial<FeedState>): void {
        if (this.closed) return;
        this.state = { ...this.state, ...next };
        for (const listener of this.listeners) listener();
    }

    /**
     * Ask for the picture once, after any request already on its way. Two
     * refreshes asked while one waits are one more request, not two (asking
     * for what either wanted: watched, full, fresh).
     */
    refresh(options: RefreshOptions = {}): Promise<Fetched> {
        if (this.next) {
            const was = this.next.options;
            this.next.options = { watch: was.watch || options.watch, probe: was.probe && options.probe, fresh: was.fresh || options.fresh };
            return this.next.done;
        }
        const pending: { done: Promise<Fetched>; options: RefreshOptions } = { done: Promise.resolve<Fetched>('same'), options: { ...options } };
        pending.done = this.chain.then(() => {
            this.next = null;
            return this.fetch(pending.options);
        });
        this.next = pending;
        this.chain = pending.done.catch(() => undefined);
        return pending.done;
    }

    /**
     * After an edit that may run a job: the picture once the engine has run
     * it. Resolves `changed` with a new picture, `empty` when the output was
     * emptied (a failure), `same` when nothing changed (an answer kept from
     * before), `gone` without a connection. A settle asked while one is on its
     * way shares it (the card's own Make, and the echo of its op).
     */
    settle(): Promise<Fetched> {
        if (this.settling) return this.settling;
        const settling = (async () => {
            const first = await this.refresh({ watch: true });
            if (first !== 'same' || this.closed) return first;
            await pause(SETTLE_AGAIN_MS);
            return this.closed ? 'same' : this.refresh({ watch: true });
        })().finally(() => {
            if (this.settling === settling) this.settling = null;
        });
        this.settling = settling;
        return settling;
    }

    private async ask(side: number): Promise<{ read: CorePicture | 'empty' | null; gone: boolean }> {
        const answer = await this.session.request(`pixels ${this.ref} ${side}`);
        const line = answer.lines.find((l) => l.head === 'pixels');
        if (!answer.ok || !line) return { read: null, gone: Boolean(answer.gone) };
        return { read: parsePixels(line.rest), gone: false };
    }

    private async fetch(options: RefreshOptions): Promise<Fetched> {
        if (this.closed) return 'gone';
        if (this.following && !options.fresh) return 'same';
        if (options.watch) this.set({ waitingSince: now() });
        if (options.probe && !options.fresh && this.state.picture && this.state.holds === 'picture') {
            const probe = await this.ask(PROBE_SIDE);
            if (this.closed) return 'gone';
            if (probe.gone) {
                this.set({ waitingSince: null });
                return 'gone';
            }
            const mark = probe.read && probe.read !== 'empty' ? probe.read.mark : null;
            if (mark !== null && mark === this.probed) {
                this.set({ waitingSince: null });
                return 'same';
            }
            this.probed = mark;
        }
        const { read, gone } = await this.ask(this.side);
        if (this.closed) return 'gone';
        if (read === null) {
            this.set({ waitingSince: null });
            return gone ? 'gone' : 'same';
        }
        return this.take(read, options.fresh);
    }

    /** Whether the engine says each new picture itself. */
    get follows(): boolean {
        return this.session.pictures !== undefined;
    }

    /** Show each new picture as the engine in this page says it, until what is returned is called. */
    follow(): () => void {
        const source = this.session.pictures;
        if (!source) return () => {};
        const stop = source.follow(this.ref, this.side, (picture) => void (this.closed || this.take(picture)));
        this.following = true;
        return () => {
            this.following = false;
            stop();
        };
    }

    /** What the output holds now. */
    private take(read: ShownPicture, fresh = false): Fetched {
        if (read === 'empty') {
            const was = this.state.holds;
            if (fresh && this.state.picture) {
                // Another engine, or another patch: the last picture is not this one's.
                keep(this.session, this.key, null);
                this.set({ picture: null, holds: 'empty', waitingSince: null, version: this.state.version + 1 });
                return 'empty';
            }
            this.set({ holds: 'empty', waitingSince: null });
            return was === 'empty' ? 'same' : 'empty';
        }
        const same = this.state.picture?.mark === read.mark && this.state.holds === 'picture';
        if (same) {
            this.set({ waitingSince: null });
            return 'same';
        }
        keep(this.session, this.key, read);
        this.set({ picture: read, holds: 'picture', waitingSince: null, version: this.state.version + 1 });
        return 'changed';
    }
}

/** Forget the pictures kept for a session (tests). */
export function _forgetPicturesForTests(session: object): void {
    forgetPictures(session);
}
