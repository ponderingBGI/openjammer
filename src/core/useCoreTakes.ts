/**
 * A node's takes, for the Picture card's strip (`CorePictureRefs.tsx`):
 * `results <node>` newest first, asked when the card comes, after every job
 * of the node that is done, and with more as the strip is scrolled to its end.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useCoreRuntime } from './coreRuntime';
import { jobsOf } from './coreJobs';
import { fetchTakes, filesHere, judgeTakes } from './corePhotos';
import type { Take, TakeGone } from './pictureRefs';
import type { Kind } from './protocol';

/** How many takes are asked for at first, and how many more each time the strip is scrolled to its end. */
const TAKES_AT_FIRST = 12;
const TAKES_MOST = 64;
/** When the takes are asked for again after a job is done. */
const AFTER_DONE_MS = [150, 1200] as const;

/**
 * A node's takes, as the strip shows them: asked for when the card comes,
 * after every job of the node that is done, and again with more as the strip
 * is scrolled to its end. With the files beside the patch, to dim a take
 * whose photo is gone.
 */
export function useTakes(nodeId: string): { takes: Take[]; here: Map<string, string>; more: () => void } {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const [count, setCount] = useState(TAKES_AT_FIRST);
    const [found, setFound] = useState<{ takes: Take[]; here: Map<string, string> }>({ takes: [], here: new Map() });
    const asked = useRef(0);
    const ask = useCallback(async () => {
        if (!session) return;
        const mine = ++asked.current;
        const takes = await fetchTakes(session, nodeId, count);
        // The files beside the patch matter only for a take made from a photo, or from bytes set back from their blob.
        const files = takes?.some((take) => take.via.size > 0 || [...take.inputs.values()].some((value) => value.startsWith('bytes:')));
        const here = files ? await filesHere(session) : new Map<string, string>();
        if (mine !== asked.current || !takes) return;
        setFound({ takes, here });
    }, [session, nodeId, count]);
    useEffect(() => {
        if (!session) return undefined;
        // Asked once the effect has run, and again on what the engine says.
        void Promise.resolve().then(ask);
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const offs = [
            jobsOf(session).onEnd((node, end) => {
                if (node !== nodeId || end !== 'done') return;
                // The history writes a result on its own thread: `results` lists it a moment after `done`.
                for (const ms of AFTER_DONE_MS) {
                    const timer = setTimeout(() => {
                        timers.delete(timer);
                        void ask();
                    }, ms);
                    timers.add(timer);
                }
            }),
            () => timers.forEach((timer) => clearTimeout(timer)),
            session.on('loaded', () => void ask()),
            // A take kept beside the patch, or a photo sent: a dimmed take may come back.
            session.on('kept', () => void ask()),
        ];
        return () => offs.forEach((off) => off());
    }, [session, nodeId, ask]);
    const more = useCallback(() => {
        setCount((was) => (found.takes.length >= was && was < TAKES_MOST ? Math.min(TAKES_MOST, was + TAKES_AT_FIRST) : was));
    }, [found.takes.length]);
    return { ...found, more };
}

/** How soon after a change the takes are judged again: a burst of edits is judged once. */
const JUDGE_AFTER_MS = 150;
const NOTHING_JUDGED: ReadonlyMap<string, TakeGone> = new Map();

/**
 * Whether each take of a node costs nothing to go back to (`judgeTakes`),
 * by its key: judged when the takes come, and again whenever what they
 * depend on may have changed (an edit here or inside a group, a file kept
 * beside the patch, a job of any node done, failed or stopped, the patch
 * read again). A take not judged yet is not in the map.
 */
export function useTakeJudgement(nodeId: string, kind: Kind | undefined, takes: Take[], here: Map<string, string>): ReadonlyMap<string, TakeGone> {
    const binding = useCoreRuntime((state) => state.binding);
    const [judged, setJudged] = useState<{ takes: Take[]; found: ReadonlyMap<string, TakeGone> }>({ takes: [], found: NOTHING_JUDGED });
    useEffect(() => {
        if (!binding || !takes.length) return undefined;
        const session = binding.session;
        let live = true;
        let asked = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const judge = () => {
            timer = null;
            const mine = ++asked;
            void judgeTakes(binding, nodeId, kind, takes, new Set(here.keys())).then(
                (found) => {
                    if (live && mine === asked) setJudged({ takes, found });
                },
                () => {},
            );
        };
        const soon = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(judge, JUDGE_AFTER_MS);
        };
        judge();
        const offs = [
            session.on('op', soon),
            session.on('inside', soon),
            session.on('kept', soon),
            session.on('loaded', soon),
            session.on('job', (_node, news) => {
                if (news.what === 'done' || news.what === 'failed' || news.what === 'stopped') soon();
            }),
        ];
        return () => {
            live = false;
            if (timer) clearTimeout(timer);
            offs.forEach((off) => off());
        };
    }, [binding, nodeId, kind, takes, here]);
    // Judged for other takes than these (the list was asked again): not yet for these.
    return judged.takes === takes ? judged.found : NOTHING_JUDGED;
}
