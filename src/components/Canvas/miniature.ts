/**
 * The inside of a node, small enough for the window on its card.
 *
 * Every card in it stands where it stands inside, so going in is one straight
 * zoom from this picture to the place itself (`flight.ts`).
 */

import type { Connection, GraphNode } from '../../engine/types';
import { getNodeDimensions, useGraphStore } from '../../store/graphStore';
import type { Camera } from './camera';

/** The window on the card, in the card's own pixels. */
export const WINDOW = { width: 192, height: 112 };
/** The room left around the cards. */
export const MARGIN = 14;
/** One small node inside does not fill the window. */
const LARGEST = 0.3;

interface Box { x: number; y: number; width: number; height: number }

/** The size each card had when it was last on screen; until then the size its kind says. */
const seen = new Map<string, { width: number; height: number }>();

const boxOf = (node: GraphNode): Box => ({ ...node.position, ...(seen.get(node.id) ?? getNodeDimensions(node)) });

/** Keep the real sizes of the cards drawn in `level`, for the next time they are drawn small. */
export function rememberSizes(level: HTMLElement): void {
    for (const root of level.querySelectorAll<HTMLElement>('[data-canvas-node-root]')) {
        const card = (root.firstElementChild ?? root) as HTMLElement;
        if (card.offsetWidth > 0) seen.set(root.dataset.canvasNodeRoot!, { width: card.offsetWidth, height: card.offsetHeight });
    }
}

/** How the inside lies in the window: `window = k * inside + (x, y)`. */
export function miniatureCamera(nodes: readonly GraphNode[], window = WINDOW): Camera | null {
    if (nodes.length === 0) return null;
    const boxes = nodes.map(boxOf);
    const left = Math.min(...boxes.map((box) => box.x));
    const top = Math.min(...boxes.map((box) => box.y));
    const width = Math.max(...boxes.map((box) => box.x + box.width)) - left;
    const height = Math.max(...boxes.map((box) => box.y + box.height)) - top;
    const k = Math.min(LARGEST, (window.width - 2 * MARGIN) / width, (window.height - 2 * MARGIN) / height);
    return {
        k,
        x: (window.width - width * k) / 2 - left * k,
        y: (window.height - height * k) / 2 - top * k,
    };
}

export const insideOf = (nodeId: string): GraphNode[] => useGraphStore.getState().getNodesAtLevel(nodeId);

interface MiniatureCard extends Box { id: string; group: boolean }
interface MiniatureCable { id: string; path: string; audio: boolean }
export interface Miniature { camera: Camera; cards: MiniatureCard[]; cables: MiniatureCable[] }

export function miniature(nodes: readonly GraphNode[], connections: readonly Connection[], window = WINDOW): Miniature | null {
    const camera = miniatureCamera(nodes, window);
    if (!camera) return null;
    const cards = nodes.map((node) => {
        const box = boxOf(node);
        return {
            id: node.id,
            group: node.type === 'container',
            x: box.x * camera.k + camera.x,
            y: box.y * camera.k + camera.y,
            width: box.width * camera.k,
            height: box.height * camera.k,
        };
    });
    const at = new Map(cards.map((card) => [card.id, card]));
    const cables = connections.flatMap((connection) => {
        const from = at.get(connection.sourceNodeId);
        const to = at.get(connection.targetNodeId);
        if (!from || !to) return [];
        const start = { x: from.x + from.width, y: from.y + from.height / 2 };
        const end = { x: to.x, y: to.y + to.height / 2 };
        const reach = Math.max(4, Math.abs(end.x - start.x) / 2);
        return [{
            id: connection.id,
            path: `M${start.x} ${start.y}C${start.x + reach} ${start.y} ${end.x - reach} ${end.y} ${end.x} ${end.y}`,
            audio: connection.type === 'audio',
        }];
    });
    return { camera, cards, cables };
}
