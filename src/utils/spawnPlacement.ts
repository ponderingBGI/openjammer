/**
 * Where a new card goes: the nearest place in sight that covers nothing, so
 * that the person sees it land. Everything that adds a card asks here.
 */

import type { Position } from '../engine/types';

/** In canvas units, whatever the zoom. */
export interface CardSize {
    width: number;
    height: number;
}

export type CardBox = Position & CardSize;

/** The part of the canvas that is in sight, in canvas units. */
export interface SpawnBounds {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/** How finely the canvas in sight is searched, and how far from its edge a card stays. */
const SEARCH_STEP = 20;
const EDGE = 16;
const STICKS_OUT = 60;
/** Room left between two cards. */
export const BESIDE = 24;
export const BELOW = 32;
/** How far a card stays from a cable that is not its own. */
const CLEAR = 12;
/** How much further a card goes for each cable that would pass behind a card. */
const BEHIND = 600;
/** How far under the top of a card its first socket is. */
const SOCKET = 64;
/** On how many places along it a cable is looked at that is not there yet. */
const LOOKS = 24;

/** How often a cable would pass behind a card with the new one at a place; from `most` on it need not count further. */
export type Behind = (at: Position, most: number) => number;

/**
 * The free place nearest to `at`; to the left counts double, because sound
 * goes to the right. With none anywhere near it is under what is there: a
 * card off the screen can be scrolled to, a buried one is lost. A card stays
 * `after` the edge of what it hears and `before` the edge of what it feeds,
 * where there is room, so that the sound still goes to the right; left of what
 * it feeds it may be out of sight, for the canvas steps back (`stepBack.ts`).
 *
 * It keeps off the cables too, given as points along them: a card on a cable
 * looks as if it were in it. No further than its own size, though, since
 * where the person looks matters more. And least of all does a cable pass `behind`
 * a card, its own behind others or others' behind it: that looks as if the
 * cable went into the card.
 */
export function freePlace(at: Position, size: CardSize, taken: readonly CardBox[], view?: SpawnBounds, { after = -Infinity, before = Infinity }: { after?: number; before?: number } = {}, cables: readonly Position[] = [], behind: Behind = () => 0): Position {
    const covered = ({ x, y }: Position) => taken.find((other) => x < other.x + other.width + BESIDE && other.x < x + size.width + BESIDE && y < other.y + other.height + BELOW && other.y < y + size.height + BELOW);
    const crossed = ({ x, y }: Position) => cables.some((point) => point.x > x - CLEAR && point.x < x + size.width + CLEAR && point.y > y - CLEAR && point.y < y + size.height + CLEAR);
    // When it fits nowhere whole, it sticks out as little as it can: to the right or below, where a patch goes on, or to the left of what it feeds.
    // One that hears another may go all the way out beside it: the canvas steps back to show both.
    for (const [start, end] of after > -Infinity || before < Infinity ? [[after, before], [-Infinity, Infinity]] as const : [[after, before]] as const) {
        const [left, right] = [Math.max(view?.left ?? start, start), Math.min(view?.right ?? end, end)];
        const clear = view && cables.length ? nearestFree(at, size, { ...view, left, right }, (place) => covered(place) || crossed(place), behind, size.width + size.height) : null;
        if (clear) return clear;
        const sticking = (most: number, taboo: (place: Position) => unknown, above: 0 | 1 = 0) => {
            for (let out = 0; view && out < most; out += STICKS_OUT) {
                const seen = nearestFree(at, size, { left: end < Infinity ? Math.max(view.left - out, start) : left, top: view.top - above * out, right: Math.min(view.right + out, end), bottom: view.bottom + out }, taboo, behind);
                if (seen) return seen;
            }
            return null;
        };
        const seen = sticking(Math.max(size.width, size.height) + (start > -Infinity ? 3 * STICKS_OUT : 0), covered);
        // Rather than have a cable behind a card it goes further out, over the others or under them, but only as far as the canvas can step back and show them all.
        const further = Math.min(2 * (size.width + size.height), view ? (view.bottom - view.top) / 2 : 0);
        if (seen) return behind(seen, 1) ? sticking(further, (place) => covered(place) || behind(place, 1), 1) ?? seen : seen;
    }
    const place = { x: at.x, y: at.y };
    for (let other = covered(place); other; other = covered(place)) place.y = other.y + other.height + BELOW;
    return place;
}

const steps = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / SEARCH_STEP) + 1 }, (_, i) => from + i * SEARCH_STEP);

function nearestFree(at: Position, size: CardSize, view: SpawnBounds, covered: (at: Position) => unknown, behind: Behind, most = Infinity): Position | null {
    const right = view.right - EDGE - size.width;
    const bottom = view.bottom - EDGE - size.height;
    if (right < view.left + EDGE || bottom < view.top + EDGE) return null;
    const within = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));
    const wish = { x: within(at.x, view.left + EDGE, right), y: within(at.y, view.top + EDGE, bottom) };
    if (!covered(wish) && !behind(wish, 1)) return wish;
    let best: Position | null = null;
    let least = most;
    // The wished column and row too, so that a card stands in line with its neighbour.
    for (const x of [wish.x, ...steps(view.left + EDGE, right)]) {
        for (const y of [wish.y, ...steps(view.top + EDGE, bottom)]) {
            const near = Math.max(x - at.x, (at.x - x) * 2) + Math.abs(y - at.y);
            if (near >= least || covered({ x, y })) continue;
            const far = near + BEHIND * behind({ x, y }, Math.ceil((least - near) / BEHIND));
            if (far >= least) continue;
            least = far;
            best = { x, y };
        }
    }
    return best;
}

/** Points along a cable that is not drawn yet, from one card to another: as cables hang, level where they leave and where they arrive. */
export function cableBetween(from: CardBox, to: CardBox): Position[] {
    const [a, b] = [{ x: from.x + from.width, y: from.y + Math.min(SOCKET, from.height / 2) }, { x: to.x, y: to.y + Math.min(SOCKET, to.height / 2) }];
    const reach = Math.max(BESIDE, Math.abs(b.x - a.x) / 2);
    return Array.from({ length: LOOKS + 1 }, (_, i) => {
        const t = i / LOOKS;
        const [start, out, back, end] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
        return { x: start * a.x + out * (a.x + reach) + back * (b.x - reach) + end * b.x, y: (start + out) * a.y + (back + end) * b.y };
    });
}

/** Whether a cable passes behind a card. */
export const isBehind = (cable: readonly Position[], { x, y, width, height }: CardBox): boolean => {
    // It runs from left to right but for its two bends: most cards are off to one side of it.
    const [a, b] = [cable[0]!, cable.at(-1)!];
    if (Math.max(a.y, b.y) <= y || Math.min(a.y, b.y) >= y + height) return false;
    for (const point of cable) if (point.x > x && point.x < x + width && point.y > y && point.y < y + height) return true;
    return false;
};

/** The size of every card that is drawn now, in canvas units, by node id. */
export function measureRenderedCards(zoom: number): Map<string, CardSize> {
    const sizes = new Map<string, CardSize>();
    for (const element of document.querySelectorAll('.oj-node')) {
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        // A card carries no id of its own; every one of its ports does.
        const id = element.querySelector('[data-node-id]')?.getAttribute('data-node-id');
        if (id) sizes.set(id, { width: box.width / (zoom || 1), height: box.height / (zoom || 1) });
    }
    return sizes;
}
