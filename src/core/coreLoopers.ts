/**
 * "Pause loopers" on the core: View, Pause loopers holds every looper of the
 * served patch where it is, and Resume loopers lets the held ones go on from
 * there. The old app's menu item held its engine's continuous sources; on the
 * core each `audio.looper` holds itself, on its `pause` trigger, and goes on
 * with `play` (`kinds/audio.looper/README.md`).
 *
 * As in the old app, this is a performer's gesture and not an edit: triggers
 * are fired (`fire <node>.pause`), nothing is written into the patch and
 * nothing goes into undo. What is held is the engine's to say: a looper held
 * says `state` 6, so a second canvas, a controller wired into `pause` or the
 * looper's own button all show here.
 *
 * Types only from the session, so the always-loaded menu bar can import this.
 */

import { useCallback, useSyncExternalStore } from 'react';
import type { CoreAnswer, CoreSession } from './CoreSession';
import { useCoreRuntime } from './coreRuntime';
import { LOOPER_HELD } from './liveFaces';
import { useGraphStore } from '../store/graphStore';

/** The kind that loops. */
export const LOOPER_KIND = 'audio.looper';

type Loopers = Pick<CoreSession, 'patch' | 'values' | 'fire'>;

/** The loopers of the served patch, by id, in the order the patch has them. */
export function loopersIn(session: Pick<CoreSession, 'patch'>): string[] {
    return [...session.patch.nodes].filter(([, node]) => node.kind === LOOPER_KIND).map(([id]) => id);
}

/** The loopers a pause holds now, as the engine last said. */
export function heldLoopers(session: Pick<CoreSession, 'patch' | 'values'>): string[] {
    return loopersIn(session).filter((id) => Number(session.values.get(`${id}.state`)) === LOOPER_HELD);
}

/**
 * The menu's one gesture: with a looper held, let every held one go on;
 * otherwise hold them all. Says what the engine refused, or nothing.
 */
export async function toggleLoopers(session: Loopers): Promise<string[]> {
    const held = heldLoopers(session);
    const [ids, port] = held.length ? [held, 'play'] : [loopersIn(session), 'pause'];
    const answers: CoreAnswer[] = await Promise.all(ids.map((id) => session.fire(`${id}.${port}`)));
    return answers.flatMap((answer) => (answer.ok || answer.gone ? [] : answer.reasons));
}

/**
 * How many loopers the served patch has and how many are held, kept up to
 * date from their `state` outputs. Watches only while mounted.
 */
export function useLoopers(): { count: number; held: number } {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const hub = useCoreRuntime((state) => state.hub);
    // The graph changes with every edit; the ids of the loopers seldom do.
    const ids = useGraphStore(() => (session ? loopersIn(session).join(' ') : ''));
    const subscribe = useCallback((changed: () => void) => {
        if (!hub || !ids) return () => {};
        const offs = ids.split(' ').map((id) => hub.subscribe(`${id}.state`, changed));
        return () => offs.forEach((off) => off());
    }, [hub, ids]);
    const held = useSyncExternalStore(subscribe, () => (session && ids ? heldLoopers(session).length : 0));
    return { count: ids ? ids.split(' ').length : 0, held };
}
