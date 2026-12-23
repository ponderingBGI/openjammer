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

/**
 * The free place nearest to `at`; to the left counts double, because sound
 * goes to the right. With none anywhere near it is under what is there: a
 * card off the screen can be scrolled to, a buried one is lost. A card that
 * feeds another stays left of it, `before` its edge, out of sight if need be:
 * the canvas steps back for it (`stepBack.ts`).
 */
export function freePlace(at: Position, size: CardSize, taken: readonly CardBox[], view?: SpawnBounds, before = Infinity): Position {
    const covered = ({ x, y }: Position) => taken.find((other) => x < other.x + other.width + BESIDE && other.x < x + size.width + BESIDE && y < other.y + other.height + BELOW && other.y < y + size.height + BELOW);
    // When it fits nowhere whole, it sticks out as little as it can: to the right or below, where a patch goes on, or to the left of what it feeds.
    for (const end of new Set([before, Infinity])) {
        for (let out = 0; view && out < Math.max(size.width, size.height); out += STICKS_OUT) {
            const seen = nearestFree(at, size, { left: end < Infinity ? view.left - out : view.left, top: view.top, right: Math.min(view.right + out, end), bottom: view.bottom + out }, covered);
            if (seen) return seen;
        }
    }
    const place = { x: at.x, y: at.y };
    for (let other = covered(place); other; other = covered(place)) place.y = other.y + other.height + BELOW;
    return place;
}

const steps = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / SEARCH_STEP) + 1 }, (_, i) => from + i * SEARCH_STEP);

function nearestFree(at: Position, size: CardSize, view: SpawnBounds, covered: (at: Position) => unknown): Position | null {
    const right = view.right - EDGE - size.width;
    const bottom = view.bottom - EDGE - size.height;
    if (right < view.left + EDGE || bottom < view.top + EDGE) return null;
    const within = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));
    const wish = { x: within(at.x, view.left + EDGE, right), y: within(at.y, view.top + EDGE, bottom) };
    if (!covered(wish)) return wish;
    let best: Position | null = null;
    let least = Infinity;
    // The wished column and row too, so that a card stands in line with its neighbour.
    for (const x of [wish.x, ...steps(view.left + EDGE, right)]) {
        for (const y of [wish.y, ...steps(view.top + EDGE, bottom)]) {
            const far = Math.max(x - at.x, (at.x - x) * 2) + Math.abs(y - at.y);
            if (far >= least || covered({ x, y })) continue;
            least = far;
            best = { x, y };
        }
    }
    return best;
}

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
