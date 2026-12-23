/**
 * Socket geometry: where a cable is hooked before its card is drawn.
 *
 * Cables are anchored by measuring the socket in the DOM. `getPortPosition` is
 * the FALLBACK, used on the frames where a node's DOM does not exist yet (a
 * project load, a node the canvas has not painted). A fallback on the card's
 * edge shows the player a cable that snaps a frame later.
 */
import { describe, expect, it } from 'vitest';
import { nodeDefinitions } from '../registry';
import type { GraphNode, PortDefinition } from '../types';
import { SOCKET_INSET_PX, getPortPosition, socketColumnX } from '../../utils/portPositions';

const port = (id: string, direction: PortDefinition['direction']): PortDefinition => ({ id, name: id, type: 'audio', direction });
const node: GraphNode = {
    id: 'fx', type: 'effect', category: 'effects', position: { x: 300, y: 50 }, data: {}, parentId: null, childIds: [],
    ports: [port('a', 'input'), port('b', 'input'), port('c', 'input'), port('out', 'output')],
};
const { width, height } = nodeDefinitions.effect.dimensions!;

describe('a socket before its card is drawn', () => {
    it('is as far in as on the card: 14px body padding + 9px socket radius', () => {
        expect(SOCKET_INSET_PX).toBe(14 + 9);
        expect(getPortPosition(node, 'a')!.x).toBeCloseTo(300 + SOCKET_INSET_PX, 5);
        expect(getPortPosition(node, 'out')!.x).toBeCloseTo(300 + width - SOCKET_INSET_PX, 5);
    });

    it('has a row of its own on its side, and one alone is in the middle of them', () => {
        const rows = ['a', 'b', 'c'].map((id) => (getPortPosition(node, id)!.y - 50) / height);
        [0.45, 0.65, 0.85].forEach((row, at) => expect(rows[at]).toBeCloseTo(row, 6));
        expect((getPortPosition(node, 'out')!.y - 50) / height).toBeCloseTo(0.65, 6);
    });

    it('is nowhere for a port the node does not have', () => {
        expect(getPortPosition(node, 'gone')).toBeNull();
    });

    it('never lets the two columns cross on a narrow card', () => {
        expect(socketColumnX(50, 'output') - socketColumnX(50, 'input')).toBeGreaterThan(0.35);
    });
});
