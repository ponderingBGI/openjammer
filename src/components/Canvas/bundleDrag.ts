/**
 * A bundle in hand on the canvas: picked up from a node's bundle handle, or a
 * cable being moved, until it is dropped on a node. The canvas draws it and
 * drops it (`NodeCanvas.tsx`); what the drop asks of the engine is
 * `core/coreCables.ts`.
 */

import { create } from 'zustand';
import type { CableKind } from '@openjammer/oj-ui';
import type { BundleInHand } from '../../core/coreCables';

interface BundleDragState {
    bundle: BundleInHand | null;
    /** The colour it is drawn in. */
    kind: CableKind;
    /** Where it was picked up, in screen pixels: a handle's middle. A moved cable starts at its sockets instead. */
    anchor: { x: number; y: number } | null;
    /** Where the pointer is, in screen pixels. */
    pointer: { x: number; y: number } | null;
    /** The card it is over, and the sockets there that it would go into. */
    over: { node: string; sockets: readonly string[] } | null;
    pick: (bundle: BundleInHand, kind: CableKind, at: { x: number; y: number }, anchor?: { x: number; y: number }) => void;
    move: (x: number, y: number) => void;
    clear: () => void;
}

export const useBundleDrag = create<BundleDragState>((set) => ({
    bundle: null,
    kind: 'control',
    anchor: null,
    pointer: null,
    over: null,
    pick: (bundle, kind, at, anchor) => set({ bundle, kind, pointer: at, anchor: anchor ?? null, over: null }),
    move: (x, y) => set({ pointer: { x, y } }),
    clear: () => set({ bundle: null, anchor: null, pointer: null, over: null }),
}));

/** Whether something let go on `target` was let go on open paper: on the canvas, and on no card. */
export function isPaper(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest('.node-canvas') !== null && target.closest('[data-canvas-node-root]') === null;
}

/** The node card and the input under a screen point, by their store id and port id. */
export function dropTargetAt(x: number, y: number): { node: string; port?: string } | null {
    const element = typeof document !== 'undefined' ? document.elementFromPoint(x, y) : null;
    const card = element?.closest<HTMLElement>('[data-canvas-node-root]');
    const node = card?.dataset.canvasNodeRoot;
    if (!node) return null;
    const socket = element?.closest<HTMLElement>('[data-port-id]');
    const port = socket && socket.dataset.nodeId === node ? socket.dataset.portId : undefined;
    return port ? { node, port } : { node };
}
