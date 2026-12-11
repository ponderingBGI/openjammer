/**
 * Saving and making are two things. Every change is sent at once (autosave),
 * and sending never runs a worker's job. Only a confirm does: `make <node>`
 * at a node, which the engine flows downstream to every worker's job the node
 * feeds, itself included (`core/README.md`, Jobs). Enter in a field of a node
 * is that confirm (`confirmAt`), and a node with a job downstream that waits
 * for a press shows one small Make control (`useBehindDownstream`).
 *
 * What is downstream is read here from what the page already holds: the
 * patch's wires (and the insides of groups read so far) and the job board's
 * `waiting press` (`coreJobs.ts`). Nothing is polled.
 */

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { CoreDoc, Kind } from './protocol';
import type { CoreInside } from './CoreSession';
import type { CoreGraphBinding } from './coreGraph';
import { jobsOf, type CoreJobs } from './coreJobs';
import { splitStoreId } from './coreGroups';
import { useCoreRuntime } from './coreRuntime';
import { useGraphStore } from '../store/graphStore';

/** What the reading needs of a session. */
export interface ConfirmSession {
    patch: CoreDoc;
    kinds: ReadonlyMap<string, Kind>;
    insides: ReadonlyMap<string, CoreInside>;
}

/** Whether a kind's job is run by a worker program: such a job waits for a press in a served patch. */
export function isWorkerJob(kind: Kind | undefined): boolean {
    return Boolean(kind && kind.clock === 'job' && kind.worker);
}

/** The patch of a level: the root's (holder null), or the inside of the node `holder` (`a/b`), as far as it was read. */
function levelDoc(session: ConfirmSession, holder: string | null): CoreDoc | null {
    let doc: CoreDoc = session.patch;
    if (holder === null) return doc;
    for (const name of holder.split('/')) {
        const kind = doc.nodes.get(name)?.kind;
        const inside = kind ? session.insides.get(kind) : undefined;
        if (!inside) return null;
        doc = inside.patch;
    }
    return doc;
}

/** Every worker's job inside a node made of a patch, however deep, as the engine names them (`g/gen`). */
function jobsInside(session: ConfirmSession, kind: string, prefix: string, found: string[], depth = 0): void {
    const inside = session.insides.get(kind);
    if (!inside || depth > 16) return;
    for (const [id, node] of inside.patch.nodes) {
        const nodeKind = session.kinds.get(node.kind);
        if (isWorkerJob(nodeKind)) found.push(`${prefix}${id}`);
        else if (nodeKind?.patch) jobsInside(session, node.kind, `${prefix}${id}/`, found, depth + 1);
    }
}

/**
 * The worker's jobs a press at `nodeId` reaches: the node itself when it is
 * one, and every one its outputs lead to through any nodes between, at its
 * level and inside the groups it feeds. Ids as the canvas and the engine name
 * them (`g/gen` inside the group `g`).
 */
export function downstreamJobs(session: ConfirmSession, nodeId: string): string[] {
    const { holder, local } = splitStoreId(nodeId);
    const doc = levelDoc(session, holder);
    if (!doc?.nodes.has(local)) return [];
    const prefix = holder === null ? '' : `${holder}/`;
    // Who reads each node's outputs: a wire is keyed by the input it leads to.
    const readers = new Map<string, string[]>();
    for (const [input, from] of doc.wires) {
        const source = from.slice(0, from.lastIndexOf('.'));
        const reader = input.slice(0, input.lastIndexOf('.'));
        let list = readers.get(source);
        if (!list) readers.set(source, (list = []));
        list.push(reader);
    }
    const found: string[] = [];
    const seen = new Set([local]);
    const look = [local];
    while (look.length) {
        const at = look.shift()!;
        const kindId = doc.nodes.get(at)?.kind;
        const kind = kindId ? session.kinds.get(kindId) : undefined;
        if (isWorkerJob(kind)) found.push(`${prefix}${at}`);
        else if (kind?.patch && kindId) jobsInside(session, kindId, `${prefix}${at}/`, found);
        for (const next of readers.get(at) ?? []) {
            if (seen.has(next)) continue;
            seen.add(next);
            look.push(next);
        }
    }
    return found;
}

/**
 * Confirm at a node: the engine makes every worker's job downstream of it
 * that its inputs no longer answer (`make <node>`, sent right behind the edit
 * that came before it). Nothing is asked when no worker's job is downstream,
 * or of an engine that does not run jobs beside the patch. Resolves to
 * whether a press was sent.
 */
export function confirmAt(binding: CoreGraphBinding | null | undefined, nodeId: string): boolean {
    if (!binding) return false;
    const jobs = jobsOf(binding.session);
    if (jobs.live !== true || !downstreamJobs(binding.session, nodeId).length) return false;
    void jobs.make(nodeId, () => binding.press(nodeId));
    return true;
}

const nothing = () => () => {};

/**
 * Whether a worker's job downstream of a node waits for a press: its inputs
 * changed and nothing kept answers them. Read again with every change of the
 * job board and of the patch's wires.
 */
export function useBehindDownstream(nodeId: string): boolean {
    const binding = useCoreRuntime((state) => state.binding);
    // The wires as the projection shows them: a change of them changes what is downstream.
    const wires = useGraphStore((state) => state.connections);
    const below = useMemo(
        () => (binding ? downstreamJobs(binding.session, nodeId) : []),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the wires say when to read again
        [binding, nodeId, wires],
    );
    // A node that feeds no worker's job never needs the board: most faces ask nothing.
    const feeds = below.length > 0;
    const jobs: CoreJobs | null = useMemo(() => (binding && feeds ? jobsOf(binding.session) : null), [binding, feeds]);
    const subscribe = useCallback((changed: () => void) => (jobs ? jobs.subscribe(changed) : nothing()), [jobs]);
    const boardVersion = useSyncExternalStore(subscribe, () => jobs?.version ?? 0);
    return useMemo(() => {
        if (!jobs || jobs.live !== true) return false;
        const held = jobs.heldNodes();
        return held.size > 0 && below.some((node) => held.has(node));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the board's version says when to read again
    }, [jobs, below, boardVersion]);
}
