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
const BESIDE = 24;
export const BELOW = 32;

/**
 * The free place nearest to `at`; to the left counts double, because sound
 * goes to the right. With none anywhere near it is under what is there: a
 * card off the screen can be scrolled to, a buried one is lost.
 */
export function freePlace(at: Position, size: CardSize, taken: readonly CardBox[], view?: SpawnBounds): Position {
    const covered = ({ x, y }: Position) => taken.find((other) => x < other.x + other.width + BESIDE && other.x < x + size.width + BESIDE && y < other.y + other.height + BELOW && other.y < y + size.height + BELOW);
    // When it fits nowhere whole, it sticks out as little as it can: to the right or below, where a patch goes on.
    for (let out = 0; view && out < Math.max(size.width, size.height); out += STICKS_OUT) {
        const seen = nearestFree(at, size, { left: view.left, top: view.top, right: view.right + out, bottom: view.bottom + out }, covered);
        if (seen) return seen;
    }
    const place = { x: at.x, y: at.y };
    for (let other = covered(place); other; other = covered(place)) place.y = other.y + other.height + BELOW;
    return place;
}

function nearestFree(at: Position, size: CardSize, view: SpawnBounds, covered: (at: Position) => unknown): Position | null {
    const right = view.right - EDGE - size.width;
    const bottom = view.bottom - EDGE - size.height;
    if (right < view.left + EDGE || bottom < view.top + EDGE) return null;
    const within = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));
    const wish = { x: within(at.x, view.left + EDGE, right), y: within(at.y, view.top + EDGE, bottom) };
    if (!covered(wish)) return wish;
    let best: Position | null = null;
    let least = Infinity;
    for (let x = view.left + EDGE; x <= right; x += SEARCH_STEP) {
        for (let y = view.top + EDGE; y <= bottom; y += SEARCH_STEP) {
            const far = Math.max(x - at.x, (at.x - x) * 2) + Math.abs(y - at.y);
            if (far >= least || covered({ x, y })) continue;
            least = far;
            best = { x, y };
        }
    }
    return best;
}

/** The size each type was last drawn at: a card is as tall as what is in it, which no declaration knows. */
const measuredByType = new Map<string, CardSize>();

/** For tests: nothing was ever drawn. */
export function resetMeasuredCards(): void {
    measuredByType.clear();
}

/** The size of every card that is drawn now, by node id. */
export function measureRenderedCards(zoom: number, typeOf: (nodeId: string) => string | undefined): { byId: Map<string, CardSize> } {
    const byId = new Map<string, CardSize>();
    if (typeof document === 'undefined') return { byId };
    const scale = zoom || 1;
    for (const element of document.querySelectorAll('.oj-node')) {
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        // A card carries no id of its own; every one of its ports does.
        const id = element.querySelector('[data-node-id]')?.getAttribute('data-node-id');
        if (!id) continue;
        const size = { width: box.width / scale, height: box.height / scale };
        byId.set(id, size);
        const type = typeOf(id);
        if (type) measuredByType.set(type, size);
    }
    return { byId };
}

/** How big a card of this type will be: as it was drawn before, else as it is declared. */
export function spawnCardSize(type: string, declared: CardSize = { width: 200, height: 150 }): CardSize {
    return measuredByType.get(type) ?? declared;
}
