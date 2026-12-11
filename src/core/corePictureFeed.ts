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
 * caller asks for a modest poll while the picture is on screen.
 *
 * **A job running.** While a job runs, today's engine answers no request. So
 * a `pixels` request that is not answered within a moment means a job holds
 * the engine: {@link FeedState.waitingSince} says since when, and the card
 * shows its wash from it. After an edit, {@link PictureFeed.settle} asks
 * twice when the first answer is the old picture: the edit's `ok` comes before
 * the block that runs the job, so a request heard in that same pass would read
 * the picture from before; the second is heard after it.
 *
 * The last picture a node showed is kept for the session, so a card that
 * comes back on screen shows it at once, and a node whose job failed (which
 * empties its output) keeps showing its last picture.
 */

import type { CoreSession } from './CoreSession';
import { parsePixels, type CorePicture } from './corePictures';

/** What a feed needs of the session. */
export type FeedSession = Pick<CoreSession, 'request'>;

export interface FeedState {
    /** The last picture the output held, kept through an empty one. */
    picture: CorePicture | null;
    /** What the output held at the last answer: a picture, nothing (never made, or a failed job), or not asked yet. */
    holds: 'picture' | 'empty' | 'unknown';
    /** Since when (`performance.now()`) a request has been waiting for its answer, or null. */
    waitingSince: number | null;
    /** Counts the pictures shown, so a new one can be told from a refresh that changed nothing. */
    version: number;
}

const kept = new WeakMap<object, Map<string, CorePicture>>();

function keptFor(session: object): Map<string, CorePicture> {
    let found = kept.get(session);
    if (!found) kept.set(session, (found = new Map()));
    return found;
}

/** How long `settle` waits before asking a second time. */
export const SETTLE_AGAIN_MS = 150;

/** The outcome of one `pixels` request. */
export type Fetched = 'changed' | 'same' | 'empty' | 'gone';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class PictureFeed {
    private state: FeedState;
    private readonly listeners = new Set<() => void>();
    private chain: Promise<unknown> = Promise.resolve();
    /** A request asked for and not started yet: refreshes asked meanwhile share it. */
    private next: Promise<Fetched> | null = null;
    private closed = false;

    private readonly session: FeedSession;
    readonly ref: string;
    readonly side: number;

    constructor(session: FeedSession, ref: string, side: number) {
        this.session = session;
        this.ref = ref;
        this.side = side;
        const picture = keptFor(session).get(ref) ?? null;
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
     * refreshes asked while one waits are one more request, not two.
     */
    refresh(): Promise<Fetched> {
        if (this.next) return this.next;
        const next = this.chain.then(() => {
            this.next = null;
            return this.fetch();
        });
        this.next = next;
        this.chain = next.catch(() => undefined);
        return next;
    }

    /**
     * After an edit that may run a job: the picture once the engine has run
     * it. Resolves `changed` with a new picture, `empty` when the output was
     * emptied (a failure), `same` when nothing changed (an answer kept from
     * before), `gone` without a connection.
     */
    async settle(): Promise<Fetched> {
        const first = await this.refresh();
        if (first !== 'same' || this.closed) return first;
        await pause(SETTLE_AGAIN_MS);
        return this.closed ? 'same' : this.refresh();
    }

    private async fetch(): Promise<Fetched> {
        if (this.closed) return 'gone';
        this.set({ waitingSince: now() });
        const answer = await this.session.request(`pixels ${this.ref} ${this.side}`);
        if (this.closed) return 'gone';
        const line = answer.lines.find((l) => l.head === 'pixels');
        if (!answer.ok || !line) {
            this.set({ waitingSince: null });
            return answer.gone ? 'gone' : 'same';
        }
        const read = parsePixels(line.rest);
        if (read === null) {
            this.set({ waitingSince: null });
            return 'same';
        }
        if (read === 'empty') {
            const was = this.state.holds;
            this.set({ holds: 'empty', waitingSince: null });
            return was === 'empty' ? 'same' : 'empty';
        }
        const same = this.state.picture?.mark === read.mark && this.state.holds === 'picture';
        if (same) {
            this.set({ waitingSince: null });
            return 'same';
        }
        keptFor(this.session).set(this.ref, read);
        this.set({ picture: read, holds: 'picture', waitingSince: null, version: this.state.version + 1 });
        return 'changed';
    }
}

/** Forget the pictures kept for a session (tests). */
export function _forgetPicturesForTests(session: object): void {
    kept.delete(session);
}
