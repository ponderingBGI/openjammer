/**
 * Room for a card that goes on a cable: between the two it joins. When they
 * stand too close side by side, the one the sound goes to moves on, and with it
 * all that stands to its right, so the patch keeps its shape and nothing is covered.
 */

import type { Position } from '../engine/types';
import { freePlace, type CardBox, type CardSize } from './spawnPlacement';

/** How much of a cable is left to see on each side. */
const CABLE = 64;

export function roomOnCable(cards: ReadonlyMap<string, CardBox>, from: string, to: string, size: CardSize): { at: Position; moved: Map<string, Position> } | null {
    const [a, b] = [cards.get(from), cards.get(to)];
    if (!a || !b) return null;
    const moved = new Map<string, Position>();
    const end = a.x + a.width;
    let at = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const [upper, lower] = a.y < b.y ? [a, b] : [b, a];
    const bottom = upper.y + upper.height;
    // One that stands under or before the other is not in the way: nothing moves for it.
    if (lower.y - bottom >= size.height + 2 * CABLE) at = { x: at.x, y: (bottom + lower.y - size.height) / 2 };
    else if (b.x >= end) {
        const more = Math.max(0, size.width + 2 * CABLE - (b.x - end));
        if (more) for (const [id, card] of cards) if (card.x >= b.x) moved.set(id, { x: card.x + more, y: card.y });
        at = { x: (end + b.x + more - size.width) / 2, y: at.y };
    }
    return { at: freePlace(at, size, [...cards].map(([id, card]) => ({ ...card, ...moved.get(id) }))), moved };
}
