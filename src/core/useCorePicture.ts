/**
 * The picture an output holds, for a face: a {@link PictureFeed} kept fresh
 * by what the engine says (`corePictureFeed.ts`), for as long as the face is
 * on screen.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react';
import { useCoreRuntime } from './coreRuntime';
import { forgetPictures, PictureFeed, type FeedState } from './corePictureFeed';
import { jobsOf, type CoreJobs, type Job } from './coreJobs';
import { insideReaches, opReaches, pictureLevels, type PictureLevel } from './corePictures';

export interface PictureOptions {
    /** The longest side to ask for. */
    side: number;
    /** The node whose inputs make the picture: ops on it or upstream of it ask again. */
    node?: string;
    /** A job: its `busy` going back to 0 asks again. */
    job?: boolean;
    /** Ask again this often (ms) while on screen, for a picture nothing says changed (0: never). */
    poll?: number;
    /** Whether the face is on screen ({@link useOnScreen}): a poll runs only then, and coming back asks again. */
    visible?: boolean;
}

/**
 * Whether an element is in the window now. The canvas keeps every card
 * mounted, so a card scrolled or zoomed away is still there: this is what
 * stops its poll. Without an `IntersectionObserver` (a test's DOM) it is.
 */
export function useOnScreen(element: RefObject<Element | null>): boolean {
    const [shown, setShown] = useState(true);
    useEffect(() => {
        const target = element.current;
        if (!target || typeof IntersectionObserver === 'undefined') return undefined;
        const observer = new IntersectionObserver((entries) => {
            const last = entries[entries.length - 1];
            if (last) setShown(last.isIntersecting);
        });
        observer.observe(target);
        return () => observer.disconnect();
    }, [element]);
    return shown;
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
    const { side, node, job = false, poll = 0, visible = true } = options;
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
        // A reconnect or a reload: what was kept may be another engine's, or another patch's.
        offs.push(session.on('loaded', () => {
            forgetPictures(session);
            void feed.refresh({ fresh: true });
        }));
        // The size the output says: a picture made, emptied, or of another shape.
        if (hub) offs.push(hub.subscribe(feed.ref, () => void feed.refresh()));
        // An edit on the node or upstream of it, in the patch or inside a group
        // it is in: the picture once the engine ran it.
        if (node) {
            let timer: ReturnType<typeof setTimeout> | null = null;
            const later = () => {
                if (timer) clearTimeout(timer);
                timer = setTimeout(() => {
                    timer = null;
                    void feed.settle();
                }, OPS_SETTLE_MS);
            };
            const levels = () => pictureLevels(session.patch, session.kinds, session.insides, node);
            // Where edits reached it before the last one, too: a node deleted, or a wire taken away, fed it until then.
            let before = levels();
            const heard = (reaches: (now: PictureLevel[]) => boolean) => {
                const was = before;
                before = levels();
                if (reaches(was) || reaches(before)) later();
            };
            offs.push(session.on('op', (op) => heard((at) => opReaches(at, null, op as Parameters<typeof opReaches>[2]))));
            offs.push(session.on('inside', (kind, line) => heard((at) => insideReaches(at, session.kinds, kind, line))));
            offs.push(() => {
                if (timer) clearTimeout(timer);
            });
            // An engine that runs jobs beside the patch says when one is done:
            // in its news, and with `busy` going back to 0.
            if (job) {
                offs.push(jobsOf(session).onEnd((ended) => {
                    if (ended === node) void feed.refresh();
                }));
            }
            if (job && hub) {
                let was = hub.get(`${node}.busy`);
                offs.push(hub.subscribe(`${node}.busy`, (value) => {
                    if (Number(was) >= 0.5 && Number(value) < 0.5) void feed.refresh();
                    was = value;
                }));
            }
        }
        return () => offs.forEach((off) => off());
    }, [feed, session, hub, node, job]);

    // A poll, only while on screen: a tiny picture first, the full one only when it changed.
    useEffect(() => {
        if (!feed || poll <= 0 || !visible) return undefined;
        void feed.refresh({ probe: true });
        const timer = setInterval(() => {
            if (typeof document === 'undefined' || !document.hidden) void feed.refresh({ probe: true });
        }, poll);
        return () => clearInterval(timer);
    }, [feed, poll, visible]);

    return { state, feed };
}

/**
 * The job a node's worker runs or waits to run, from the engine's news
 * (`coreJobs.ts`), and whether the engine says such news at all (`live`:
 * null until known, false for an engine that holds everything while a job
 * runs). `null` reads nothing.
 */
export function useCoreJob(node: string | null): { live: boolean | null; job: Job | null; jobs: CoreJobs | null } {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const jobs = useMemo(() => (session ? jobsOf(session) : null), [session]);
    const subscribe = useCallback((changed: () => void) => (jobs ? jobs.subscribe(changed) : nothing()), [jobs]);
    // The board's version: a new one for every change, so the job below is read again.
    useSyncExternalStore(subscribe, () => jobs?.version ?? 0);
    return { live: jobs?.live ?? null, job: node && jobs ? jobs.get(node) : null, jobs };
}
