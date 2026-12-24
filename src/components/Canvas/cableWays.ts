/**
 * Which way a cable goes when a card stands before it: around it, between two
 * cards or past the outermost, so that every cable is seen from socket to
 * socket. One that has nothing before it hangs as it likes (`cableHang`).
 *
 * The way runs from left to right, as sound does. What lies between the two
 * sockets is cut at the edges of the cards into slabs; at each cut the cable is
 * at one height, and within a slab it changes height only where all of the
 * heights between are free. So it touches no card, whatever the way. Of all
 * such ways it takes the shortest. Cables that go through the same gap lie side
 * by side in it.
 */

import { cableHang, cablePoint, type CablePoint } from '@openjammer/oj-ui';
import type { CardBox } from '../../utils/spawnPlacement';

export interface CableRun {
    key: string;
    start: CablePoint;
    end: CablePoint;
    /** The cards it hangs between: they are never in its way. */
    from: string;
    to: string;
}

export type CableWay = readonly CablePoint[];

/** How far a cable stays from a card it passes. */
const CLEAR = 10;
/** In a gap narrower than this it lies in the middle; past the edge of a card with more room it goes this far from it. */
const NARROW = 48;
const PAST = 18;
/** Two cables beside each other. */
const APART = 7;
/** Where the sockets are nearer than this, or the cable runs back, there is no way to lay it. */
const LEAST = 48;
/** A change of height in less room than this would be a kink. */
const TURN = 22;
/** What a change of height costs beyond its length, so that a way has few of them. */
const BEND = 24;
/** The most cards that are looked at for one cable: those nearest to it. */
const MOST = 24;
const LOOKS = 24;

/** The heights a level part of a way may have. */
interface Level { key: string; points: [CablePoint, CablePoint]; low: number; high: number; from: number; to: number }

/** Whether a cable that just hangs there would pass behind one of these cards. */
function hangsBehind(start: CablePoint, end: CablePoint, cards: readonly CardBox[]): boolean {
    const hang = cableHang(start, end);
    const [low, high] = [Math.min(start.y, end.y), Math.max(hang.a.y, hang.b.y)];
    const near = cards.filter((card) => card.y < high && card.y + card.height > low);
    if (!near.length) return false;
    for (let i = 1; i < LOOKS; i++) {
        const { x, y } = cablePoint(start, end, hang, i / LOOKS);
        if (near.some((card) => x > card.x && x < card.x + card.width && y > card.y && y < card.y + card.height)) return true;
    }
    return false;
}

/** The points between which a cable goes, level at each of them; null where there is no way through. */
function shortest(start: CablePoint, end: CablePoint, cards: readonly CardBox[]): CablePoint[] | null {
    const walls = cards.map((card) => ({ left: card.x - CLEAR, right: card.x + card.width + CLEAR, top: card.y - CLEAR, bottom: card.y + card.height + CLEAR }));
    /** Whether all of this is free. */
    const free = (left: number, right: number, low: number, high: number) => !walls.some((wall) => wall.left < right && wall.right > left && wall.top < high && wall.bottom > low);
    const cuts = [...new Set([start.x, end.x, ...walls.flatMap(({ left, right }) => [left, right]).filter((x) => x > start.x && x < end.x)])].sort((a, b) => a - b);
    const heights = [...new Set([start.y, end.y, ...walls.flatMap(({ top, bottom }) => [top, bottom])])].sort((a, b) => a - b);
    const last = cuts.length - 1;
    /** For each cut, by height: what the best way there costs, and at which height it was before. */
    let costs = heights.map((y) => (y === start.y ? 0 : Infinity));
    const back: number[][] = [];
    for (let i = 0; i < last; i++) {
        const [left, right] = [cuts[i]!, cuts[i + 1]!];
        const wide = right - left >= TURN;
        const next = heights.map(() => Infinity);
        const came = heights.map(() => -1);
        costs.forEach((cost, from) => {
            if (cost === Infinity) return;
            for (const step of [1, -1]) {
                // Further up or down as long as nothing stands there.
                for (let to = step > 0 ? from : from - 1; to >= 0 && to < heights.length; to += step) {
                    if ((to !== from && !wide) || !free(left, right, Math.min(heights[from]!, heights[to]!), Math.max(heights[from]!, heights[to]!) + 0.01)) break;
                    const all = cost + (to === from ? 0 : BEND + Math.abs(heights[to]! - heights[from]!));
                    if (all < next[to]!) [next[to], came[to]] = [all, from];
                }
            }
        });
        costs = next;
        back.push(came);
    }
    let at = heights.indexOf(end.y);
    if (costs[at] === Infinity) return null;
    const points = [{ x: cuts[last]!, y: heights[at]! }];
    for (let i = last - 1; i >= 0; i--) {
        at = back[i]![at]!;
        points.unshift({ x: cuts[i]!, y: heights[at]! });
    }
    // As few turns as it can do with: from each point on as far as nothing stands between.
    const way = [points[0]!];
    for (let i = 0; i < last;) {
        let to = last;
        while (to > i + 1 && !free(points[i]!.x, points[to]!.x, Math.min(points[i]!.y, points[to]!.y), Math.max(points[i]!.y, points[to]!.y) + 0.01)) to--;
        way.push(points[to]!);
        i = to;
    }
    return way;
}

/** Put the level parts that share a gap beside each other, in the order they come in, so that few of them cross. */
function sideBySide(levels: Level[]): void {
    const groups: Level[][] = [];
    for (const level of levels) {
        const same = groups.find((group) => group.some((one) => one.low === level.low && one.high === level.high && one.points[0].x < level.points[1].x && level.points[0].x < one.points[1].x));
        if (same) same.push(level);
        else groups.push([level]);
    }
    for (const group of groups) {
        const { low, high, points: [{ y }] } = group[0]!;
        group.sort((a, b) => a.from - b.from || a.to - b.to);
        const apart = Math.min(APART, (high - low) / group.length);
        const wide = apart * (group.length - 1);
        const first = high - low < NARROW ? (low + high - wide) / 2 : y - low < high - y ? low + PAST - CLEAR : high - PAST + CLEAR - wide;
        group.forEach(({ points }, i) => { for (const point of points) point.y = first + i * apart; });
    }
}

/** The ways of the cables that have a card before them, by their keys. The others are left out. */
export function waysAround(runs: readonly CableRun[], cards: ReadonlyMap<string, CardBox>): Map<string, CableWay> {
    const ways = new Map<string, CableWay>();
    const levels: Level[] = [];
    const all = [...cards];
    for (const { key, start, end, from, to } of runs) {
        if (end.x - start.x < LEAST) continue;
        const beside = all.flatMap(([id, card]) => (id !== from && id !== to && card.x - CLEAR < end.x && card.x + card.width + CLEAR > start.x ? [card] : []));
        if (!beside.length || !hangsBehind(start, end, beside)) continue;
        const [low, high] = [Math.min(start.y, end.y), Math.max(start.y, end.y)];
        const far = (card: CardBox) => Math.max(0, card.y - high, low - card.y - card.height);
        const near = beside.length > MOST ? beside.sort((a, b) => far(a) - far(b)).slice(0, MOST) : beside;
        const way = shortest(start, end, near);
        if (!way) continue;
        for (let i = 1; i < way.length; i++) {
            const [a, b] = [way[i - 1]!, way[i]!];
            // Its sockets stand where they are.
            if (a.y !== b.y || i === 1 || i === way.length - 1) continue;
            const over = near.filter((card) => card.x - CLEAR < b.x && card.x + card.width + CLEAR > a.x);
            if (over.length) levels.push({
                key, points: [a, b], from: way[i - 2]!.y, to: way[i + 1]!.y,
                low: Math.max(-Infinity, ...over.flatMap((card) => (card.y + card.height + CLEAR <= a.y ? [card.y + card.height + CLEAR] : []))),
                high: Math.min(Infinity, ...over.flatMap((card) => (card.y - CLEAR >= a.y ? [card.y - CLEAR] : []))),
            });
        }
        ways.set(key, way.slice(1, -1));
    }
    sideBySide(levels);
    return ways;
}

/** Every card where it is drawn now, in canvas units, but for those a hand holds. */
export function cardsDrawn(content: HTMLElement, inHand: ReadonlySet<string> | null): Map<string, CardBox> {
    const paper = content.getBoundingClientRect();
    const scale = paper.width / content.offsetWidth || 1;
    const cards = new Map<string, CardBox>();
    for (const root of content.querySelectorAll<HTMLElement>('[data-canvas-node-root]')) {
        const id = root.dataset.canvasNodeRoot!;
        if (inHand?.has(id)) continue;
        const box = (root.querySelector('.oj-node') ?? root).getBoundingClientRect();
        if (box.width) cards.set(id, { x: (box.left - paper.left) / scale, y: (box.top - paper.top) / scale, width: box.width / scale, height: box.height / scale });
    }
    return cards;
}
