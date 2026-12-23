/**
 * What an {@link Action} is offered and run against: what is chosen, and where
 * the person points. {@link buildPaletteCtx} is for the canvas as a whole,
 * {@link buildMenuCtx} for a point on it or one of its nodes.
 *
 * `node` and `selectedIds` are for showing and for `enabled` only: a `run`
 * reads the store again before it changes anything.
 */

import { useGraphStore } from './graphStore';
import type { ActionCtx, TargetKind } from './commandRegistry';
import type { Position, GraphNode } from '../engine/types';

/**
 * Build the palette's {@link ActionCtx} from the current graph selection.
 *
 * - `targetKinds` always includes `'global'` and `'selection'`; when EXACTLY one
 *   node is selected it also includes `'node'` and sets `node`.
 * - `selectedIds` ← the current selection (registration/insertion order of the
 *   underlying Set).
 * - `point` is undefined: the palette has no canvas point.
 */
export function buildPaletteCtx(): ActionCtx {
    const graph = useGraphStore.getState();
    const selectedIds = Array.from(graph.selectedNodeIds);

    const targetKinds: TargetKind[] = ['global', 'selection'];
    let node: ActionCtx['node'];

    if (selectedIds.length === 1) {
        const only = graph.nodes.get(selectedIds[0]);
        if (only) {
            targetKinds.push('node');
            node = only;
        }
    }

    return {
        targetKinds,
        selectedIds,
        node,
        point: undefined,
    };
}

/**
 * Build the context menu's {@link ActionCtx} from the
 * clicked canvas point (and the right-clicked node, when one is given).
 *
 * - `targetKinds` always includes `'global'`, `'canvasPoint'` and `'selection'`;
 *   when `opts.node` is given it ALSO includes `'node'` and sets `node`. (Port /
 *   connection right-click targets are a FUTURE milestone — intentionally absent.)
 * - `point` ← `opts.point` (the canvas-space click position the menu acts at).
 * - `selectedIds` ← the current selection snapshot.
 *
 * Like the palette ctx this is a DISPLAY snapshot: `run(ctx)` handlers must
 * RE-READ `useGraphStore.getState()` by id before mutating.
 */
export function buildMenuCtx(opts: { point: Position; node?: GraphNode }): ActionCtx {
    const graph = useGraphStore.getState();
    const selectedIds = Array.from(graph.selectedNodeIds);

    const targetKinds: TargetKind[] = ['global', 'canvasPoint', 'selection'];
    let node: ActionCtx['node'];

    if (opts.node) {
        targetKinds.push('node');
        node = opts.node;
    }

    return {
        targetKinds,
        selectedIds,
        node,
        point: opts.point,
    };
}

/**
 * Context key for context-aware frecency. Single-selected node → `sel:${type}`
 * so a learned pick is keyed to "while a <type> node is selected"; otherwise
 * `'canvas:empty'`. (The menu's richer key is M4 — not added here.)
 */
export function paletteContextKey(ctx: ActionCtx): string {
    if (ctx.node) return `sel:${ctx.node.type}`;
    return 'canvas:empty';
}
