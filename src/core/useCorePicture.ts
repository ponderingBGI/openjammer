/**
 * The picture an output holds, for a face: a {@link PictureFeed} kept fresh
 * by what the engine says (`corePictureFeed.ts`), for as long as the face is
 * on screen.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useCoreRuntime } from './coreRuntime';
import { PictureFeed, type FeedState } from './corePictureFeed';
import { nodeOfOp, upstreamOf } from './corePictures';

export interface PictureOptions {
    /** The longest side to ask for. */
    side: number;
    /** The node whose inputs make the picture: ops on it or upstream of it ask again. */
    node?: string;
    /** A job: its `busy` going back to 0 asks again. */
    job?: boolean;
    /** Ask again this often (ms) while on screen, for a picture nothing says changed (0: never). */
    poll?: number;
}

const NONE: FeedState = { picture: null, holds: 'unknown', waitingSince: null, version: 0 };
const nothing = () => () => {};

/** How long a trail of ops is waited out before the picture is asked for. */
const OPS_SETTLE_MS = 120;

/**
 * The picture an output (`node.port`) holds, and the feed behind it (for a
 * card that asks it to settle after its own edit). `null` reads nothing.
 */
export function useCorePicture(ref: string | null, options: PictureOptions): { state: FeedState; feed: PictureFeed | null } {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const hub = useCoreRuntime((state) => state.hub);
    const { side, node, job = false, poll = 0 } = options;
    // Not closed when the face leaves: an effect may be cleaned up and run
    // again on the same feed (React's strict mode), and a feed nobody listens
    // to costs nothing. Its last picture is kept for the session either way.
    const feed = useMemo(() => (session && ref ? new PictureFeed(session, ref, side) : null), [session, ref, side]);
    const subscribe = useCallback((changed: () => void) => (feed ? feed.subscribe(changed) : nothing()), [feed]);
    const state = useSyncExternalStore(subscribe, () => (feed ? feed.get() : NONE));

    useEffect(() => {
        if (!feed || !session) return undefined;
        const offs: Array<() => void> = [];
        void feed.refresh();
        // The size the output says: a picture made, emptied, or of another shape.
        if (hub) offs.push(hub.subscribe(feed.ref, () => void feed.refresh()));
        // An edit on the node or upstream of it: the picture once the engine ran it.
        if (node) {
            let timer: ReturnType<typeof setTimeout> | null = null;
            offs.push(session.on('op', (op) => {
                const about = nodeOfOp(op as { op: string; id?: string; ref?: string; to?: string });
                if (!about || !upstreamOf(session.patch, node).has(about)) return;
                if (timer) clearTimeout(timer);
                timer = setTimeout(() => {
                    timer = null;
                    void feed.settle();
                }, OPS_SETTLE_MS);
            }));
            offs.push(() => {
                if (timer) clearTimeout(timer);
            });
            // An engine that runs jobs beside the patch says when one is done.
            if (job && hub) {
                let was = hub.get(`${node}.busy`);
                offs.push(hub.subscribe(`${node}.busy`, (value) => {
                    if (Number(was) >= 0.5 && Number(value) < 0.5) void feed.refresh();
                    was = value;
                }));
            }
        }
        if (poll > 0) {
            const timer = setInterval(() => {
                if (typeof document === 'undefined' || !document.hidden) void feed.refresh();
            }, poll);
            offs.push(() => clearInterval(timer));
        }
        return () => offs.forEach((off) => off());
    }, [feed, session, hub, node, job, poll]);

    return { state, feed };
}
