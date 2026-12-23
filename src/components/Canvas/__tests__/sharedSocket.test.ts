import { describe, expect, test } from 'vitest';
import { endIn, nearestIn, shareSockets } from '../sharedSocket';

const socket = { x: 500, y: 100 };
const cable = (key: string, y: number, end = socket) => ({ key, wires: [{ start: { x: 0, y }, end }] });

describe('cables in one socket', () => {
    test('a cable alone in a socket ends in its middle', () => {
        const shared = shareSockets([cable('a', 0), cable('b', 0, { x: 500, y: 140 })]);
        expect(shared.size).toBe(0);
        expect(endIn(shared, 'a', socket)).toBe(socket);
    });

    test('two lie side by side, the one from above on top', () => {
        const shared = shareSockets([cable('low', 300), cable('high', 0)]);
        const [low, high] = [endIn(shared, 'low', socket), endIn(shared, 'high', socket)];
        expect(low.y - high.y).toBe(10);
        expect((low.y + high.y) / 2).toBe(socket.y);
        expect([low.x, high.x]).toEqual([500, 500]);
    });

    test('a hundred still end inside the socket', () => {
        const all = Array.from({ length: 100 }, (_, i) => cable(String(i), i));
        const shared = shareSockets(all);
        for (const { key } of all) expect(Math.abs(endIn(shared, key, socket).y - socket.y)).toBeLessThanOrEqual(7.001);
    });

    test('several wires of one cable are one cable there', () => {
        expect(shareSockets([{ key: 'rope', wires: [{ start: socket, end: socket }, { start: socket, end: socket }] }]).size).toBe(0);
    });

    test('the one nearest to the hand is taken', () => {
        const shared = shareSockets([cable('low', 300), cable('high', 0)]);
        expect(nearestIn(shared, socket, { x: 498, y: 96 })).toBe('high');
        expect(nearestIn(shared, socket, { x: 503, y: 105 })).toBe('low');
        expect(nearestIn(shared, { x: 0, y: 0 }, { x: 0, y: 0 })).toBeUndefined();
    });
});
