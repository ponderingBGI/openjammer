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
}

/** A letter on the screen, and a line of them, in pixels. A name keeps one letter's room to the next. */
const LETTER = 6.4;
export const LINE = 15;
/** A longer name ends in dots. */
export const LONGEST = 18;

/**
 * The cards whose names are written over them at this zoom. None lies on
 * another, or on a card that is not its own.
 */
export function namesWithRoom(cards: readonly FarCard[], zoom: number): ReadonlySet<string> {
    const line = LINE / zoom;
    const written: { left: number; top: number; right: number; bottom: number }[] = [];
    const shown = new Set<string>();
    const inOrder = [...cards].sort((a, b) => b.weight - a.weight || a.y - b.y || a.x - b.x);
    for (const card of inOrder) {
        const [left, top, bottom] = [card.x, card.y - line, card.y];
        const right = left + ((Math.min(card.name.length, LONGEST) + 1) * LETTER) / zoom;
        const meets = (box: { left: number; top: number; right: number; bottom: number }) => box.left < right && box.right > left && box.top < bottom && box.bottom > top;
        if (written.some(meets)) continue;
        if (cards.some((other) => other !== card && meets({ left: other.x, top: other.y, right: other.x + other.width, bottom: other.y + other.height }))) continue;
        written.push({ left, top, right, bottom });
        shown.add(card.id);
    }
    return shown;
}
