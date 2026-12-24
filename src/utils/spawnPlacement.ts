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
/** What it costs a card joined to others to stick out of sight, for each unit: the canvas steps back a little sooner than the card goes far from them. */
const UNSEEN = 2;
/** What it costs one to stand where the sound would go back to the left. */
const BACKWARDS = 800;
/** What it costs a place that no other card is in line with: a card goes this much further to stand in a row or a column. */
const OUT_OF_LINE = 120;
/** Room left between two cards. */
export const BESIDE = 24;
export const BELOW = 32;
/** Room between two cards that a cable joins, or two columns of them. */
export const JOINED = 70;
/** So much less room is enough where a card stands in line with others: cards of one row are not all of one height. */
const LEEWAY = 8;

/**
 * The free place nearest to `at`; to the left counts double, because sound
 * goes to the right. With none anywhere near it is under what is there: a
 * card off the screen can be scrolled to, a buried one is lost. A card stays
 * `after` the edge of what it hears and `before` the edge of what it feeds,
 * where there is room, so that the sound still goes to the right; left of what
 * it feeds it may be out of sight, for the canvas steps back (`stepBack.ts`).
 * Cables need no room: they go around it (`cableWays.ts`).
 */
export function freePlace(at: Position, size: CardSize, taken: readonly CardBox[], view?: SpawnBounds, { after = -Infinity, before = Infinity }: { after?: number; before?: number } = {}): Position {
    const covered = ({ x, y }: Position, less = 0) => taken.find((other) => x < other.x + other.width + BESIDE - less && other.x < x + size.width + BESIDE - less && y < other.y + other.height + BELOW - less && other.y < y + size.height + BELOW - less);
    const joined = after > -Infinity || before < Infinity;
    // When it fits nowhere whole, it sticks out as little as it can: to the right or below, where a patch goes on, or to the left of what it feeds.
    // One that is joined to another does so rather than go far from it, all the way out beside it if need be: the canvas steps back to show both.
    const most = Math.max(size.width, size.height) + (joined ? 3 * STICKS_OUT : 0);
    let best: { place: Position; far: number } | null = null;
    for (const [start, end, wrong] of joined ? [[after, before, 0], [-Infinity, Infinity, BACKWARDS]] as const : [[after, before, 0]] as const) {
        for (let out = 0; view && out < most && wrong + out * UNSEEN < (best?.far ?? Infinity); out += STICKS_OUT) {
            const seen = nearestFree(at, size, { left: Math.max(view.left - (end < Infinity ? out : 0), start), top: view.top, right: Math.min(view.right + out, end), bottom: view.bottom + out }, taken, covered);
            if (seen && !joined) return seen.place;
            const far = seen ? seen.far + wrong + out * UNSEEN : Infinity;
            if (seen && far < (best?.far ?? Infinity)) best = { place: seen.place, far };
        }
    }
    if (best) return best.place;
    const place = { x: at.x, y: at.y };
    for (let other = covered(place); other; other = covered(place)) place.y = other.y + other.height + BELOW;
    return place;
}

/** Whether a card is in sight, all of it. */
const inSight = (view: SpawnBounds, { x, y, width, height }: CardBox): boolean => x >= view.left && y >= view.top && x + width <= view.right && y + height <= view.bottom;

/** From how much further away these are seen together: 1 where there is room for all of them now. */
export function stepsBack(view: SpawnBounds, cards: readonly CardBox[]): number {
    const wide = Math.max(...cards.map(({ x, width }) => x + width)) - Math.min(...cards.map(({ x }) => x)) + 2 * EDGE;
    const high = Math.max(...cards.map(({ y, height }) => y + height)) - Math.min(...cards.map(({ y }) => y)) + 2 * EDGE;
    return Math.max(1, wide / (view.right - view.left), high / (view.bottom - view.top));
}

/** Cards moved right or down by `far`, and with them whatever they would then lie on. */
export function push(boxes: ReadonlyMap<string, CardBox>, first: readonly string[], way: 'x' | 'y', far: number): Map<string, CardBox> {
    const moved = new Map<string, CardBox>();
    if (far <= 0) return moved;
    const next = [...first];
    for (let id = next.pop(); id !== undefined; id = next.pop()) {
        if (moved.has(id)) continue;
        const was = boxes.get(id)!;
        const box = { ...was, [way]: was[way] + far };
        moved.set(id, box);
        for (const [other, one] of boxes) if (one[way] >= was[way] && overlap(one, box)) next.push(other);
    }
    return moved;
}

export const overlap = (a: CardBox, b: CardBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Rather than stand at `under`, at the end of a column seen from far away, a new
 * card begins another column where what it feeds (`fed`) stands, and that moves
 * on by its width: null where that shows the canvas no nearer.
 */
export function nextColumn(boxes: ReadonlyMap<string, CardBox>, fed: readonly string[], under: CardBox, view: SpawnBounds, kept: readonly CardBox[] = []): { at: Position; moved: Map<string, CardBox> } | null {
    if (!fed.length || inSight(view, under)) return null;
    const { left, top, right, bottom } = view;
    const goes = fed.map((id) => boxes.get(id)!);
    const seen = [...boxes.keys()].filter((id) => overlap(boxes.get(id)!, { x: left, y: top, width: right - left, height: bottom - top }));
    const moved = push(boxes, fed, 'x', under.width + JOINED);
    const now = (id: string) => moved.get(id) ?? boxes.get(id)!;
    const at = freePlace({ x: Math.min(...goes.map(({ x }) => x)), y: Math.min(...goes.map(({ y }) => y)) }, under, [...[...boxes.keys()].map(now), ...kept]);
    const nearer = stepsBack(view, [...seen.map(now), { ...under, ...at }]) < stepsBack(view, [...seen.map((id) => boxes.get(id)!), under]) - 0.01;
    return nearer ? { at, moved } : null;
}

const steps = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / SEARCH_STEP) + 1 }, (_, i) => from + i * SEARCH_STEP);

function nearestFree(at: Position, size: CardSize, view: SpawnBounds, taken: readonly CardBox[], covered: (at: Position, less?: number) => unknown): { place: Position; far: number } | null {
    const right = view.right - EDGE - size.width;
    const bottom = view.bottom - EDGE - size.height;
    if (right < view.left + EDGE || bottom < view.top + EDGE) return null;
    const within = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));
    const wish = { x: within(at.x, view.left + EDGE, right), y: within(at.y, view.top + EDGE, bottom) };
    const farFrom = ({ x, y }: Position) => Math.max(x - at.x, (at.x - x) * 2) + Math.abs(y - at.y);
    if (!covered(wish)) return { place: wish, far: farFrom(wish) };
    let best: Position | null = null;
    let least = Infinity;
    // The columns and rows that are there too, right under each card, and the wished ones.
    const [columns, rows] = [new Set(taken.map(({ x }) => x)), new Set(taken.map(({ y }) => y))];
    const [across, down] = [[wish.x, ...columns, ...steps(view.left + EDGE, right)].filter((x) => x >= view.left + EDGE && x <= right), [wish.y, ...rows, ...taken.map(({ y, height }) => y + height + BELOW), ...steps(view.top + EDGE, bottom)].filter((y) => y >= view.top + EDGE && y <= bottom)];
    for (const x of across) {
        for (const y of down) {
            const far = farFrom({ x, y }) + (columns.has(x) ? 0 : OUT_OF_LINE) + (rows.has(y) ? 0 : OUT_OF_LINE);
            if (far >= least || covered({ x, y }, columns.has(x) || rows.has(y) ? LEEWAY : 0)) continue;
            least = far;
            best = { x, y };
        }
    }
    return best && { place: best, far: least };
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
