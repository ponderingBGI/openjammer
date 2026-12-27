/**
 * Which way a cable goes when a card stands before it: around it, between two
 * cards or past the outermost, so that every cable is seen from socket to
 * socket. One that has nothing before it hangs as it likes (`cableHang`).
 *
 * One that has to go back, to a card that stands further left or under its own,
 * leaves its card to the right, goes back through a gap and comes in from the
 * left, as every cable does (`loopBack`).
 *
 * The others run from left to right, as sound does. What lies between the two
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
/** Where the sockets are nearer than this, one card stands over the other: the cable has to go back. */
const LEAST = 48;
/** A change of height in less room than this would be a kink. */
const TURN = 22;
/** What a change of height costs beyond its length, so that a way has few of them. */
const BEND = 24;
/** The most cards that are looked at for one cable: those nearest to it. */
const MOST = 24;
const LOOKS = 24;
/** Cards of one row are measured a hair apart while the canvas moves: nearer than this is the same place. */
const HAIR = 0.01;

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
    const wallCount = cards.length;
    const wLeft = new Float64Array(wallCount);
    const wRight = new Float64Array(wallCount);
    const wTop = new Float64Array(wallCount);
    const wBottom = new Float64Array(wallCount);
    const cutSet = new Set<number>([start.x, end.x]);
    const heightSet = new Set<number>([start.y, end.y]);
    for (let i = 0; i < wallCount; i++) {
        const card = cards[i]!;
        const l = card.x - CLEAR;
        const r = card.x + card.width + CLEAR;
        const t = card.y - CLEAR;
        const b = card.y + card.height + CLEAR;
        wLeft[i] = l;
        wRight[i] = r;
        wTop[i] = t;
        wBottom[i] = b;
        if (l > start.x && l < end.x) cutSet.add(l);
        if (r > start.x && r < end.x) cutSet.add(r);
        heightSet.add(t);
        heightSet.add(b);
    }
    const cuts = Array.from(cutSet).sort((a, b) => a - b);
    const heights = Array.from(heightSet).sort((a, b) => a - b);
    const H = heights.length;
    const last = cuts.length - 1;
    /** For each cut, by height: what the best way there costs, and at which height it was before. */
    let costs = new Float64Array(H);
    costs.fill(Infinity);
    const startH = heights.indexOf(start.y);
    costs[startH] = 0;
    const back: Int32Array[] = new Array(last);
    const slabIdx = new Int32Array(wallCount);
    for (let i = 0; i < last; i++) {
        const left = cuts[i]!;
        const right = cuts[i + 1]!;
        const wide = right - left >= TURN;
        let slabCount = 0;
        for (let w = 0; w < wallCount; w++) {
            if (wLeft[w]! < right && wRight[w]! > left) slabIdx[slabCount++] = w;
        }
        const next = new Float64Array(H);
        next.fill(Infinity);
        const came = new Int32Array(H);
        came.fill(-1);
        for (let from = 0; from < H; from++) {
            const cost = costs[from]!;
            if (cost === Infinity) continue;
            const hFrom = heights[from]!;
            // Going up (to >= from): wall blocks iff wBottom > hFrom + HAIR && wTop < heights[to] - HAIR.
            let ceiling = Infinity;
            // Going down (to < from): wall blocks iff wTop < hFrom - HAIR && wBottom > heights[to] + HAIR.
            let floor = -Infinity;
            const fromPlus = hFrom + HAIR;
            const fromMinus = hFrom - HAIR;
            for (let s = 0; s < slabCount; s++) {
                const w = slabIdx[s]!;
                if (wBottom[w]! > fromPlus && wTop[w]! < ceiling) ceiling = wTop[w]!;
                if (wTop[w]! < fromMinus && wBottom[w]! > floor) floor = wBottom[w]!;
            }
            // Check to === from and upward steps.
            for (let to = from; to < H; to++) {
                if (to !== from && !wide) break;
                const hTo = heights[to]!;
                if (ceiling < hTo - HAIR) break;
                const all = cost + (to === from ? 0 : BEND + (hTo - hFrom));
                if (all < next[to]!) {
                    next[to] = all;
                    came[to] = from;
                }
            }
            // Check downward steps (to < from).
            if (wide) {
                for (let to = from - 1; to >= 0; to--) {
                    const hTo = heights[to]!;
                    if (floor > hTo + HAIR) break;
                    const all = cost + BEND + (hFrom - hTo);
                    if (all < next[to]!) {
                        next[to] = all;
                        came[to] = from;
                    }
                }
            }
        }
        costs = next;
        back[i] = came;
    }
    let at = heights.indexOf(end.y);
    if (costs[at] === Infinity) return null;
    const points = new Array<CablePoint>(last + 1);
    points[last] = { x: cuts[last]!, y: heights[at]! };
    for (let i = last - 1; i >= 0; i--) {
        at = back[i]![at]!;
        points[i] = { x: cuts[i]!, y: heights[at]! };
    }
    /** Whether all of this is free; right at the edge of a wall is. */
    const free = (left: number, right: number, one: number, other: number): boolean => {
        const hi = (one > other ? one : other) - HAIR;
        const lo = (one < other ? one : other) + HAIR;
        for (let w = 0; w < wallCount; w++) {
            if (wLeft[w]! < right && wRight[w]! > left && wTop[w]! < hi && wBottom[w]! > lo) return false;
        }
        return true;
    };
    // As few turns as it can do with: from each point on as far as nothing stands between.
    const way = [points[0]!];
    for (let i = 0; i < last;) {
        let to = last;
        while (to > i + 1 && !free(points[i]!.x, points[to]!.x, points[i]!.y, points[to]!.y)) to--;
        way.push(points[to]!);
        i = to;
    }
    return way;
}

/** Put the level parts that share a gap beside each other, in the order they come in, so that few of them cross. */
function sideBySide(levels: Level[]): void {
    const byGap = new Map<string, Level[][]>();
    const groups: Level[][] = [];
    for (let i = 0; i < levels.length; i++) {
        const level = levels[i]!;
        const gapKey = `${level.low},${level.high}`;
        let bucket = byGap.get(gapKey);
        let same: Level[] | undefined;
        if (bucket) {
            outer: for (let g = 0; g < bucket.length; g++) {
                const group = bucket[g]!;
                for (let k = 0; k < group.length; k++) {
                    const one = group[k]!;
                    if (one.points[0].x < level.points[1].x + PAST && level.points[0].x < one.points[1].x + PAST) {
                        same = group;
                        break outer;
                    }
                }
            }
        } else {
            bucket = [];
            byGap.set(gapKey, bucket);
        }
        if (same) {
            same.push(level);
        } else {
            const created = [level];
            bucket.push(created);
            groups.push(created);
        }
    }
    for (let g = 0; g < groups.length; g++) {
        const group = groups[g]!;
        const { low, high, points: [{ y }] } = group[0]!;
        group.sort((a, b) => a.from - b.from || a.to - b.to);
        const apart = Math.min(APART, (high - low) / group.length);
        const wide = apart * (group.length - 1);
        const first = high - low < NARROW ? (low + high - wide) / 2 : y - low < high - y ? low + PAST - CLEAR : high - PAST + CLEAR - wide;
        for (let i = 0; i < group.length; i++) {
            const { points } = group[i]!;
            const nextY = first + i * apart;
            for (let p = 0; p < points.length; p++) points[p]!.y = nextY;
        }
    }
}

/** Out to the right of its card, back through a gap, and in from the left: the shortest such way; null where there is none. */
function loopBack(start: CablePoint, end: CablePoint, own: readonly [CardBox, CardBox], others: readonly CardBox[]): CablePoint[] | null {
    const cards = [...own, ...others];
    const walls = cards.map((card) => ({ left: card.x - CLEAR, right: card.x + card.width + CLEAR, top: card.y - CLEAR, bottom: card.y + card.height + CLEAR }));
    const [mine, its] = [walls[0]!, walls[1]!];
    // No room between its own two cards, as while one is carried past the other: around both would be a long way for a short cable.
    if (mine.left < its.right && its.left < mine.right && mine.top < its.bottom && its.top < mine.bottom) return null;
    const free = (a: CablePoint, b: CablePoint, but?: number) => !walls.some((wall, i) => i !== but && wall.left < Math.max(a.x, b.x) - HAIR && wall.right > Math.min(a.x, b.x) + HAIR && wall.top < Math.max(a.y, b.y) - HAIR && wall.bottom > Math.min(a.y, b.y) + HAIR);
    /** Beside its own card, or past another that stands there too; the nearest first. */
    const [outs, ins] = [
        [...new Set(cards.map((card) => card.x + card.width + PAST))].filter((x) => x >= own[0].x + own[0].width + PAST).sort((a, b) => a - b),
        [...new Set(cards.map((card) => card.x - PAST))].filter((x) => x <= own[1].x - PAST).sort((a, b) => b - a),
    ];
    let best: CablePoint[] | null = null;
    let least = Infinity;
    for (const y of new Set(walls.flatMap(({ top, bottom }) => [top, bottom]))) {
        const out = outs.find((x) => free(start, { x, y: start.y }, 0) && free({ x, y: start.y }, { x, y }));
        const back = ins.find((x) => free({ x, y: end.y }, end, 1) && free({ x, y }, { x, y: end.y }));
        if (out === undefined || back === undefined || back >= out || !free({ x: back, y }, { x: out, y })) continue;
        const long = Math.abs(start.y - y) + Math.abs(end.y - y) + 2 * (out - back);
        if (long >= least) continue;
        least = long;
        best = [start, { x: out, y: start.y }, { x: out, y }, { x: back, y }, { x: back, y: end.y }, end];
    }
    return best;
}

interface IndexedCard {
    readonly id: string;
    readonly card: CardBox;
    readonly left: number;
    readonly right: number;
    readonly origIndex: number;
}

interface CardXIndex {
    readonly items: IndexedCard[];
    readonly prefixMaxRight: Float64Array;
    readonly maxWidth: number;
}

function buildCardXIndex(cards: ReadonlyMap<string, CardBox>, inHand: ReadonlySet<string>): CardXIndex {
    const items: IndexedCard[] = [];
    let maxWidth = 0;
    let origIndex = 0;
    for (const [id, card] of cards) {
        const idx = origIndex++;
        if (inHand.has(id)) continue;
        if (card.width > maxWidth) maxWidth = card.width;
        items.push({ id, card, left: card.x - CLEAR, right: card.x + card.width + CLEAR, origIndex: idx });
    }
    items.sort((a, b) => a.left - b.left || a.origIndex - b.origIndex);
    const prefixMaxRight = new Float64Array(items.length);
    let maxRight = -Infinity;
    for (let i = 0; i < items.length; i++) {
        const r = items[i]!.right;
        if (r > maxRight) maxRight = r;
        prefixMaxRight[i] = maxRight;
    }
    return { items, prefixMaxRight, maxWidth };
}

function queryBeside(
    xIndex: CardXIndex,
    from: string,
    to: string,
    left: number,
    right: number,
    back: boolean,
): CardBox[] {
    const { items, prefixMaxRight, maxWidth } = xIndex;
    const n = items.length;
    if (n === 0) return [];
    const maxLeft = right + (back ? maxWidth : 0);
    const minRight = left - (back ? maxWidth : 0);
    // Upper bound: first index with items[i].left >= maxLeft.
    let lo = 0;
    let hi = n;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (items[mid]!.left < maxLeft) lo = mid + 1;
        else hi = mid;
    }
    const matched: IndexedCard[] = [];
    for (let i = lo - 1; i >= 0 && prefixMaxRight[i]! > minRight; i--) {
        const item = items[i]!;
        if (item.id === from || item.id === to) continue;
        const pad = back ? item.card.width : 0;
        if (item.left < right + pad && item.right > left - pad) matched.push(item);
    }
    if (matched.length > 1) matched.sort((a, b) => a.origIndex - b.origIndex);
    const result = new Array<CardBox>(matched.length);
    for (let i = 0; i < matched.length; i++) result[i] = matched[i]!.card;
    return result;
}

/** The cards that count for one cable and its way around them; null where it needs none or finds none. */
function wayOf({ start, end, from, to }: CableRun, cards: ReadonlyMap<string, CardBox>, xIndex: CardXIndex): { near: readonly CardBox[]; way: CablePoint[]; back: boolean } | null {
    const back = end.x - start.x < LEAST;
    const [left, right] = back ? [end.x, start.x] : [start.x, end.x];
    const beside = queryBeside(xIndex, from, to, left, right, back);
    const [low, high] = [Math.min(start.y, end.y), Math.max(start.y, end.y)];
    const far = (card: CardBox) => Math.max(0, card.y - high, low - card.y - card.height);
    const nearest = () => (beside.length > MOST ? beside.sort((a, b) => far(a) - far(b)).slice(0, MOST) : beside);
    if (back) {
        const [mine, its] = [cards.get(from), cards.get(to)];
        if (!mine || !its) return null;
        const near = nearest();
        const way = loopBack(start, end, [mine, its], near);
        return way && { near: [mine, its, ...near], way, back };
    }
    if (!beside.length || !hangsBehind(start, end, beside)) return null;
    const near = nearest();
    const way = shortest(start, end, near);
    return way && { near, way, back };
}

/** What was found the last time: while a hand drags one card, only its own cables need another way. */
export interface WaysFound {
    cards: string;
    of: Map<string, { ends: string; found: ReturnType<typeof wayOf> }>;
}

const NONE: ReadonlySet<string> = new Set();

/** The ways of the cables that have a card before them, by their keys; the others are left out. Cards in a hand are in nobody's way. */
export function waysAround(runs: readonly CableRun[], cards: ReadonlyMap<string, CardBox>, last: WaysFound = { cards: '', of: new Map() }, inHand: ReadonlySet<string> = NONE): Map<string, CableWay> {
    const ways = new Map<string, CableWay>();
    const levels: Level[] = [];
    const placed = (id: string) => { const card = cards.get(id); return card ? `${id} ${card.x} ${card.y} ${card.width} ${card.height}` : id; };
    const standParts: string[] = [];
    for (const [id, card] of cards) {
        if (!inHand.has(id)) standParts.push(`${id} ${card.x} ${card.y} ${card.width} ${card.height}`);
    }
    const stand = standParts.join(',');
    const known = stand === last.cards ? last.of : new Map<string, never>();
    last.cards = stand;
    last.of = new Map();
    let xIndex: CardXIndex | null = null;
    for (const run of runs) {
        const { key, start, end } = run;
        const ends = `${placed(run.from)} ${start.x} ${start.y} ${placed(run.to)} ${end.x} ${end.y}`;
        const before = known.get(key);
        let found: ReturnType<typeof wayOf>;
        if (before?.ends === ends) {
            found = before.found;
        } else {
            xIndex ??= buildCardXIndex(cards, inHand);
            found = wayOf(run, cards, xIndex);
        }
        last.of.set(key, { ends, found });
        if (!found) continue;
        const { near } = found;
        // Its points are moved beside others below.
        const way = found.way.map((point) => ({ ...point }));
        for (let i = 1; i < way.length; i++) {
            const [a, b] = [way[i - 1]!, way[i]!];
            // Its sockets stand where they are.
            if (a.y !== b.y || i === 1 || i === way.length - 1) continue;
            const minX = Math.min(a.x, b.x);
            const maxX = Math.max(a.x, b.x);
            let low = -Infinity;
            let high = Infinity;
            for (let n = 0; n < near.length; n++) {
                const card = near[n]!;
                if (card.x - CLEAR >= maxX || card.x + card.width + CLEAR <= minX) continue;
                const bottom = card.y + card.height + CLEAR;
                if (bottom <= a.y + HAIR && bottom > low) low = bottom;
                const top = card.y - CLEAR;
                if (top >= a.y - HAIR && top < high) high = top;
            }
            // With nothing on either side there is no gap to share.
            if (low === -Infinity && high === Infinity) continue;
            levels.push({ key, points: found.back ? [b, a] : [a, b], from: way[found.back ? i + 1 : i - 2]!.y, to: way[found.back ? i - 2 : i + 1]!.y, low, high });
        }
        ways.set(key, way.slice(1, -1));
    }
    sideBySide(levels);
    return ways;
}

/** Every card where it is drawn now, in canvas units. */
export function cardsDrawn(content: HTMLElement): Map<string, CardBox> {
    const paper = content.getBoundingClientRect();
    const scale = paper.width / content.offsetWidth || 1;
    const cards = new Map<string, CardBox>();
    for (const root of content.querySelectorAll<HTMLElement>('[data-canvas-node-root]')) {
        const id = root.dataset.canvasNodeRoot!;
        const box = (root.querySelector('.oj-node') ?? root).getBoundingClientRect();
        if (box.width) cards.set(id, { x: (box.left - paper.left) / scale, y: (box.top - paper.top) / scale, width: box.width / scale, height: box.height / scale });
    }
    return cards;
}
