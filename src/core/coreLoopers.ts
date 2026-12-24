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

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { CoreAnswer, CoreSession } from './CoreSession';
import type { CoreDoc } from './protocol';
import { useCoreRuntime } from './coreRuntime';
import { LOOPER_HELD } from './kindPorts';
import { useGraphStore } from '../store/graphStore';

/** The kind that loops. */
export const LOOPER_KIND = 'audio.looper';

type Walked = Pick<CoreSession, 'patch' | 'kinds' | 'insides'>;
export type Loopers = Walked & Pick<CoreSession, 'values' | 'fire' | 'readInside'>;

/** How deep the walk goes into kinds made of a patch inside kinds made of a patch. */
const DEEPEST = 16;

/**
 * The nodes of some kinds in the served patch, by the path the engine runs
 * them under: `loop` at the top, `g/loop` inside the group `g`, however deep,
 * in the order the patches have them. Only insides this session has read are
 * walked (`unreadInsides` says which are not).
 */
export function nodesOf(session: Walked, wanted: (kind: string) => boolean): { path: string; kind: string }[] {
    const found: { path: string; kind: string }[] = [];
    const walk = (patch: CoreDoc, prefix: string, depth: number) => {
        for (const [id, node] of patch.nodes) {
            if (wanted(node.kind)) found.push({ path: `${prefix}${id}`, kind: node.kind });
            const inside = session.kinds.get(node.kind)?.patch ? session.insides.get(node.kind) : undefined;
            if (inside && depth < DEEPEST) walk(inside.patch, `${prefix}${id}/`, depth + 1);
        }
    };
    walk(session.patch, '', 0);
    return found;
}

/** The constants set on a looper, by its path, in the patch or the inside it lies in. Two paths that go through one group give the same map. */
export function looperSets(session: Walked, path: string): ReadonlyMap<string, string> | null {
    const steps = path.split('/');
    let patch: CoreDoc | undefined = session.patch;
    for (const step of steps.slice(0, -1)) patch = session.insides.get(patch?.nodes.get(step)?.kind ?? '')?.patch;
    return patch?.nodes.get(steps.at(-1)!)?.sets ?? null;
}

/** The loopers of the served patch ({@link nodesOf}). */
export const loopersIn = (session: Walked): string[] => nodesOf(session, (kind) => kind === LOOPER_KIND).map(({ path }) => path);

/** The kinds made of a patch that the served patch uses, at any depth read so far, whose inside is not read yet. */
export function unreadInsides(session: Walked): string[] {
    const unread = new Set<string>();
    const walk = (patch: CoreDoc, depth: number) => {
        for (const node of patch.nodes.values()) {
            if (!session.kinds.get(node.kind)?.patch) continue;
            const inside = session.insides.get(node.kind);
            if (!inside) unread.add(node.kind);
            else if (depth < DEEPEST) walk(inside.patch, depth + 1);
        }
    };
    walk(session.patch, 0);
    return [...unread];
}

/** Read every inside not read yet, however deep, so no looper inside a group is missed. */
export async function readAllInsides(session: Walked & Pick<CoreSession, 'readInside'>): Promise<void> {
    const tried = new Set<string>();
    for (let round = 0; round < DEEPEST; round++) {
        const next = unreadInsides(session).filter((kind) => !tried.has(kind));
        if (!next.length) return;
        for (const kind of next) tried.add(kind);
        await Promise.all(next.map((kind) => session.readInside(kind)));
    }
}

/** The loopers a pause holds now, as the engine last said. */
export function heldLoopers(session: Walked & Pick<CoreSession, 'values'>): string[] {
    return loopersIn(session).filter((id) => Number(session.values.get(`${id}.state`)) === LOOPER_HELD);
}

/**
 * The menu's one gesture: with a looper held, let every held one go on;
 * otherwise hold them all, inside groups too. Says what the engine refused,
 * or nothing.
 */
export async function toggleLoopers(session: Loopers): Promise<string[]> {
    await readAllInsides(session);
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
    // An inside not read yet may hold loopers: read it, and look again once it is.
    const unread = useGraphStore(() => (session ? unreadInsides(session).join(' ') : ''));
    const [, readNow] = useState(0);
    useEffect(() => {
        if (!session || !unread || session.status !== 'live') return;
        let live = true;
        void readAllInsides(session).then(() => {
            if (live) readNow((n) => n + 1);
        });
        return () => {
            live = false;
        };
    }, [session, unread]);
    const subscribe = useCallback((changed: () => void) => {
        if (!hub || !ids) return () => {};
        const offs = ids.split(' ').map((id) => hub.subscribe(`${id}.state`, changed));
        return () => offs.forEach((off) => off());
    }, [hub, ids]);
    const held = useSyncExternalStore(subscribe, () => (session && ids ? heldLoopers(session).length : 0));
    return { count: ids ? ids.split(' ').length : 0, held };
}
