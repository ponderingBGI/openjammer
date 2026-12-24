/** Which names find room on a canvas seen from far away: as on a map, those that matter most first. */

export interface FarCard {
    id: string;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    /** Those of a higher weight come first. */
    weight: number;
    /** The sides a cable comes in or goes out at: a name there would lie under it. */
    cables?: ReadonlySet<NameAt>;
}

/** A letter on the screen, and a line of them, in pixels. A name keeps one letter's room to the next. */
const LETTER = 7.5;
const LINE = 17;
/** A longer name ends in dots. */
const LONGEST = 18;

/** Where a name is written around its card, the best place first. */
export type NameAt = 'above' | 'below' | 'right' | 'left';

/** The sides of each card that cables hang at: they go out on the right, and come in on the left. */
export function cableSides(cables: Iterable<{ sourceNodeId: string; targetNodeId: string }>): ReadonlyMap<string, ReadonlySet<NameAt>> {
    const sides = new Map<string, Set<NameAt>>();
    const at = (id: string, side: NameAt) => { sides.set(id, (sides.get(id) ?? new Set()).add(side)); };
    for (const { sourceNodeId, targetNodeId } of cables) {
        at(sourceNodeId, 'right');
        at(targetNodeId, 'left');
    }
    return sides;
}

interface Box { left: number; top: number; right: number; bottom: number }

/**
 * Where the names of the cards are written at this zoom, for as many as there is
 * room. None lies on another, or on a card that is not its own.
 */
export function namesWithRoom(cards: readonly FarCard[], zoom: number): ReadonlyMap<string, NameAt> {
    const line = LINE / zoom;
    const meet = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const boxes = new Map(cards.map((card) => [card, { left: card.x, top: card.y, right: card.x + card.width, bottom: card.y + card.height }]));
    const written: Box[] = [];
    const shown = new Map<string, NameAt>();
    const inOrder = [...cards].sort((a, b) => b.weight - a.weight || a.y - b.y || a.x - b.x);
    for (const card of inOrder) {
        const { left, top, right, bottom } = boxes.get(card)!;
        const long = ((Math.min(card.name.length, LONGEST) + 1) * LETTER) / zoom;
        const middle = (top + bottom - line) / 2;
        const places: Array<[NameAt, Box]> = [
            ['above', { left, top: top - line, right: left + long, bottom: top }],
            ['below', { left, top: bottom, right: left + long, bottom: bottom + line }],
            ['right', { left: right, top: middle, right: right + long, bottom: middle + line }],
            ['left', { left: left - long, top: middle, right: left, bottom: middle + line }],
        ];
        const free = places.find(([at, box]) => !card.cables?.has(at) && !written.some((other) => meet(box, other)) && !cards.some((other) => other !== card && meet(box, boxes.get(other)!)));
        if (!free) continue;
        written.push(free[1]);
        shown.set(card.id, free[0]);
    }
    return shown;
}
