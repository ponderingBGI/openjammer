import { describe, expect, it } from 'vitest';
import type { Connection, GraphNode } from '../../../engine/types';
import { miniature, miniatureCamera, WINDOW } from '../miniature';

const node = (id: string, x: number, y: number): GraphNode => ({ id, type: 'effect', category: 'effects', position: { x, y }, data: {}, ports: [], parentId: 'g', childIds: [] }) as unknown as GraphNode;

describe('the inside of a node in the window on its card', () => {
    it('shows every card inside the window, where it stands inside', () => {
        const nodes = [node('a', -500, 40), node('b', 200, 900), node('c', 1400, 300)];
        const small = miniature(nodes, [])!;
        for (const [index, card] of small.cards.entries()) {
            expect(card.x).toBeGreaterThanOrEqual(0);
            expect(card.y).toBeGreaterThanOrEqual(0);
            expect(card.x + card.width).toBeLessThanOrEqual(WINDOW.width);
            expect(card.y + card.height).toBeLessThanOrEqual(WINDOW.height);
            expect(card.x).toBeCloseTo(nodes[index]!.position.x * small.camera.k + small.camera.x);
        }
    });

    it('draws the wires between them, and none that leaves', () => {
        const wire = (id: string, from: string, to: string) => ({ id, sourceNodeId: from, targetNodeId: to, sourcePortId: 'o', targetPortId: 'i', type: 'audio' }) as unknown as Connection;
        const small = miniature([node('a', 0, 0), node('b', 500, 0)], [wire('w', 'a', 'b'), wire('out', 'b', 'elsewhere')])!;
        expect(small.cables.map((cable) => [cable.id, cable.audio])).toEqual([['w', true]]);
    });

    it('is nothing for an empty node, and one small card does not fill the window', () => {
        expect(miniatureCamera([])).toBeNull();
        expect(miniatureCamera([node('a', 0, 0)])!.k).toBeLessThanOrEqual(0.3);
    });
});
