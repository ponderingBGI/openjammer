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

/** The node of a port (`node.port`). */
const nodeOf = (port: string) => port.slice(0, port.lastIndexOf('.'));

/** Who reads each node's outputs at one level, by output (`node.port`): a wire is keyed by the input it leads to. */
function readersOf(doc: CoreDoc): Map<string, string[]> {
    const readers = new Map<string, string[]>();
    for (const [input, from] of doc.wires) {
        let list = readers.get(from);
        if (!list) readers.set(from, (list = []));
        list.push(nodeOf(input));
    }
    return readers;
}

/**
 * The worker's jobs a press at `nodeId` reaches: the node itself when it is
 * one, and every one its outputs lead to through any nodes between: at its
 * level, inside the groups it feeds, and out through the exposed outputs of
 * the groups it is inside, at any depth. Ids as the canvas and the engine
 * name them (`g/gen` inside the group `g`).
 */
export function downstreamJobs(session: ConfirmSession, nodeId: string): string[] {
    const { holder: startHolder, local: startLocal } = splitStoreId(nodeId);
    if (!levelDoc(session, startHolder)?.nodes.has(startLocal)) return [];
    const levels = new Map<string | null, { doc: CoreDoc; readers: Map<string, string[]> } | null>();
    const level = (holder: string | null) => {
        if (!levels.has(holder)) {
            const doc = levelDoc(session, holder);
            levels.set(holder, doc ? { doc, readers: readersOf(doc) } : null);
        }
        return levels.get(holder) ?? null;
    };
    /** The outputs of the group a level is inside, by what each leads to inside it (`node.port`). */
    const exposed = (holder: string) => {
        const { holder: outer, local: group } = splitStoreId(holder);
        const kindId = level(outer)?.doc.nodes.get(group)?.kind;
        const outs = (kindId ? session.kinds.get(kindId)?.out : undefined) ?? [];
        return { outer, group, outs };
    };
    const found: string[] = [];
    const seen = new Set([nodeId]);
    const look = [nodeId];
    const reach = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        look.push(id);
    };
    // An output (`node.port` at a level) leads to the nodes wired from it, and,
    // through each output of the group around it that it is, out to the level above.
    const follow = (holder: string | null, output: string) => {
        const prefix = holder === null ? '' : `${holder}/`;
        for (const reader of level(holder)?.readers.get(output) ?? []) reach(`${prefix}${reader}`);
        if (holder === null) return;
        const { outer, group, outs } = exposed(holder);
        for (const port of outs) {
            if (port.inside?.includes(output)) follow(outer, `${group}.${port.name}`);
        }
    };
    while (look.length) {
        const id = look.shift()!;
        const { holder, local } = splitStoreId(id);
        const here = level(holder);
        if (!here) continue;
        const prefix = holder === null ? '' : `${holder}/`;
        const kindId = here.doc.nodes.get(local)?.kind;
        const kind = kindId ? session.kinds.get(kindId) : undefined;
        if (isWorkerJob(kind)) found.push(id);
        else if (kind?.patch && kindId) jobsInside(session, kindId, `${prefix}${local}/`, found);
        const outputs = new Set([...here.readers.keys()].filter((from) => nodeOf(from) === local));
        if (holder !== null) {
            for (const port of exposed(holder).outs) {
                for (const to of port.inside ?? []) if (nodeOf(to) === local) outputs.add(to);
            }
        }
        for (const output of outputs) follow(holder, output);
    }
    return found;
}

/**
 * Confirm at a node: the engine makes every worker's job downstream of it
 * that its inputs no longer answer (`make <node>`, sent right behind the edit
 * that came before it; with `afterEdit`, `make <node> if-ok`, which makes
 * nothing when that edit was refused). Nothing is asked when no worker's job is downstream,
 * or of an engine that does not run jobs beside the patch. Resolves to
 * whether a press was sent.
 */
export function confirmAt(binding: CoreGraphBinding | null | undefined, nodeId: string, afterEdit = false): boolean {
    if (!binding) return false;
    const jobs = jobsOf(binding.session);
    if (jobs.live !== true || !downstreamJobs(binding.session, nodeId).length) return false;
    // Right behind an edit, the press is for it: made only if the engine took it.
    void jobs.make(nodeId, () => (afterEdit ? binding.press(nodeId, true) : binding.press(nodeId)));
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
    // So does an inside read since (its nodes come, and maybe no wire): a group's jobs are then known.
    const nodeCount = useGraphStore((state) => state.nodes?.size ?? 0);
    const insidesRead = binding?.session.insides?.size ?? 0;
    const below = useMemo(
        () => (binding ? downstreamJobs(binding.session, nodeId) : []),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the wires, the nodes and the insides read say when to read again
        [binding, nodeId, wires, nodeCount, insidesRead],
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
