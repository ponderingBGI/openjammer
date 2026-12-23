/**
 * Bundled cables asked of the engine: a bundle handle dropped on a node, a
 * cable moved to another node. Each is one edit of plain `wire`/`unwire`
 * lines through `applyEdit`: asked for together, taken all or none (a refused
 * line takes the others back), one step of undo, and guarded as any step is
 * (`coreUndoGuard.ts`). See `docs/bundled-cables.md`.
 */

import type { Connection } from '../engine/types';
import type { CoreGraphBinding } from './coreGraph';
import { parseLeadConnection, scopeOf, splitStoreId } from './coreGroups';
import type { CoreModel } from './projection';
import { corePortName } from './nodeKeys';
import { bundleLines, moveRopeLines } from './cables';

/** A bundle in hand: from a node's handle (`outputs`) or a cable being moved (`wires`). */
export interface BundleInHand {
    /** The store id of the node the bundle comes from. */
    source: string;
    /** The outputs a handle carries, by their core names. */
    outputs: readonly string[];
    /** A moved cable's wires, by their store ids (the inputs they lead to). */
    wires: readonly string[];
    /**
     * What each of `wires` came from when the cable was picked up
     * (`node.output`, at its level). The move is refused when any of them has
     * changed since, on this page or another. Empty for a handle.
     */
    from: readonly string[];
}

/** A cable picked up to be moved: its wires, and what each of them comes from now. */
export function ropeInHand(source: string, wires: readonly Connection[]): BundleInHand {
    return {
        source,
        outputs: [],
        wires: wires.map((wire) => wire.id),
        from: wires.map((wire) => `${splitStoreId(wire.sourceNodeId).local}.${corePortName(wire.sourcePortId)}`),
    };
}

/** Whether a cable of these wires can be picked up and moved: wires between two nodes, none a group panel's lead. */
export function movable(wires: readonly string[]): boolean {
    return wires.length > 0 && wires.every((id) => !parseLeadConnection(id) && !splitStoreId(id).local.startsWith(':'));
}

/** The lines a bundle dropped on a node (a store id) comes to, or null when the node is at another level, is the source or is no place for a cable. */
function dropLines(bundle: BundleInHand, target: string, start?: string): ((model: CoreModel) => string[] | null) | null {
    const from = splitStoreId(bundle.source);
    const to = splitStoreId(target);
    if (from.holder !== to.holder || from.local === to.local || to.local.startsWith(':')) return null;
    const prefix = from.holder === null ? '' : `${from.holder}/`;
    const inputs = bundle.wires.map((id) => id.slice(prefix.length));
    if (bundle.wires.length && !movable(bundle.wires)) return null;
    return (model) => (inputs.length ? moveRopeLines(model, inputs, to.local, start, bundle.from) : bundleLines(model, from.local, bundle.outputs, to.local, { start }));
}

/** The inputs of a node a bundle would go into if it were dropped there now. */
export function bundleAims({ session, model }: CoreGraphBinding, bundle: BundleInHand, target: string, start?: string): string[] {
    const level = scopeOf(model(), session.insides, splitStoreId(target).holder);
    const node = `${splitStoreId(target).local}.`;
    const lines = level && dropLines(bundle, target, start)?.(level.model);
    return (lines ?? []).flatMap((line) => line.match(/^wire \S+ -> (\S+)$/)?.[1] ?? []).filter((input) => input.startsWith(node)).map((input) => input.slice(node.length));
}

/**
 * Drop a bundle on a node (a store id), from the input `start` if it was
 * dropped on one. Resolves to whether anything was wired; nothing is asked
 * when nothing of it goes in there.
 */
export async function dropBundle(binding: CoreGraphBinding, bundle: BundleInHand, target: string, start?: string): Promise<boolean> {
    const build = dropLines(bundle, target, start);
    if (!build) return false;
    const result = await binding.applyEdit(build, bundle.wires.length ? 'Move cable' : 'Connect', { holder: splitStoreId(bundle.source).holder, together: true });
    return result.ok && result.lines.length > 0;
}
