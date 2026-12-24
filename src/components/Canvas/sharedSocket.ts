/**
 * Cables that end in one socket, as sounds that add up there do, lie side by
 * side in it: in the order they come from, so they do not cross on the way in,
 * and each can be seen, and taken, on its own.
 */

import type { Position } from '../../engine/types';

/** From one cable to the next, and the furthest from first to last: a well is 18 px. */
const APART = 10;
const WIDEST = 14;

interface CableEnds {
    key: string;
    wires: ReadonlyArray<{ start: Position; end: Position }>;
    /** Where it comes from, seen from the socket, when that is not its start: it goes around something. */
    past?: Position | undefined;
}

const spot = ({ x, y }: Position) => `${Math.round(x)}:${Math.round(y)}`;

/** The sockets with more than one cable in them: how far below the middle each cable ends there, by its key. */
export function shareSockets(cables: Iterable<CableEnds>): Map<string, Map<string, number>> {
    const sockets = new Map<string, Map<string, Position>>();
    for (const { key, wires, past } of cables) {
        for (const { start, end } of wires) {
            const at = spot(end);
            const there = sockets.get(at) ?? new Map<string, Position>();
            if (!there.has(key)) there.set(key, past ?? start);
            sockets.set(at, there);
        }
    }
    const shared = new Map<string, Map<string, number>>();
    for (const [at, there] of sockets) {
        if (there.size < 2) continue;
        const apart = Math.min(APART, WIDEST / (there.size - 1));
        const order = [...there].sort(([, a], [, b]) => a.y - b.y || b.x - a.x);
        shared.set(at, new Map(order.map(([key], i) => [key, (i - (order.length - 1) / 2) * apart])));
    }
    return shared;
}

/** Where the cable `key` ends in the socket at `end`. */
export function endIn(shared: ReadonlyMap<string, ReadonlyMap<string, number>>, key: string, end: Position): Position {
    const off = shared.size ? shared.get(spot(end))?.get(key) : undefined;
    return off ? { x: end.x, y: end.y + off } : end;
}

/** Of the cables that share the socket at `socket`, the one nearest to `at`. */
export function nearestIn(shared: ReadonlyMap<string, ReadonlyMap<string, number>>, socket: Position, at: Position): string | undefined {
    const there = [...(shared.get(spot(socket)) ?? [])];
    return there.sort(([, a], [, b]) => Math.abs(socket.y + a - at.y) - Math.abs(socket.y + b - at.y))[0]?.[0];
}
