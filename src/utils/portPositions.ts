/**
 * Port Position Calculator
 *
 * Where a socket is before its card is drawn: from then on the canvas measures
 * the socket itself. All positions are in canvas coordinates (not screen coordinates).
 */

import type { GraphNode, Position } from '../engine/types';
import { getNodeDefinition } from '../engine/registry';
import { getNodeDimensions } from '../store/graphStore';

/**
 * New DNA socket geometry (master-plan D7). Sockets are recessed wells INSIDE
 * the node body, not dots on the card edge, so the fallback math has to land on
 * the same pixel the DOM does — otherwise every canvas mount and every node add
 * paints one frame of cables hooked to the card's corners and then snaps. The
 * covenant calls that a bug, not a cosmetic issue.
 *
 * Measured off the rendered card: 14px body padding + 9px socket radius.
 * `src/engine/__tests__/socketGeometry.test.ts` holds them to that card.
 */
export const SOCKET_INSET_PX = 23;

/**
 * Normalized x of the socket column for a node `width` px wide. Clamped at 30%
 * so the two columns of a very narrow card can never cross in the middle.
 */
export function socketColumnX(width: number, side: 'input' | 'output'): number {
    const inset = Math.min(SOCKET_INSET_PX / width, 0.3);
    return side === 'input' ? inset : 1 - inset;
}

/** The part of the card's height its sockets are spread over: they open the body, so it sits below the middle. */
const SOCKET_BAND = { start: 0.45, end: 0.85 } as const;

/** Where a node's socket is, in canvas space: one row for each port of its side, spread over the band. */
export function getPortPosition(node: GraphNode, portId: string): Position | null {
    const port = node.ports.find((p) => p.id === portId);
    if (!port) return null;
    const { width, height } = getNodeDefinition(node.type).dimensions ?? getNodeDimensions(node);
    const side = node.ports.filter((p) => p.direction === port.direction);
    const { start, end } = SOCKET_BAND;
    const y = side.length === 1 ? (start + end) / 2 : start + side.indexOf(port) * ((end - start) / (side.length - 1));
    return { x: node.position.x + socketColumnX(width, port.direction) * width, y: node.position.y + y * height };
}
