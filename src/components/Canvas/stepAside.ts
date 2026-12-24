/**
 * Cards step aside for the one that is opened. As it unfolds it pushes the
 * cards beside it out of its way, and those the ones behind them; as it closes
 * they come back. And no card lies on the edge of another: one that is wider
 * than whoever placed the next one knew pushes that along, and one laid down
 * there slides off. One laid well over another is meant to be there.
 *
 * Only on screen: where a card lies in the patch does not change, and there is
 * nothing to undo. A card taken by the hand from where it was pushed to is at
 * that place from then on.
 */

import { everyFrame, prefersReducedMotion, stepSpring } from '../../motion/spring';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { whenLetGo } from './pressed';

export interface Box { x: number; y: number; width: number; height: number }
interface Way { x: number; y: number }

/** What an opened card keeps clear around it, in canvas pixels, and less where a card lay nearer than that. */
const CLEAR = 20;
/** What is between a card and one that slid off it: a cable from one to the other is seen there. */
const APART = 40;
/** Two cards that share more than this much of the smaller one, both ways, lie over each other because somebody wants it so. */
const MEANT = 0.7;
const RESPONSE = 0.26;
/** Pushed and not placed: it swings past once, a little. */
const DAMPING = 0.78;
/** However fast it was pushed, it leaves the edge no faster than this, in canvas pixels a second. */
const FASTEST = 900;

const SIDES: readonly Way[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];

/** How far `box` lies beyond `from` on that side. Below 0 they share that much of it. */
const beyond = (from: Box, box: Box, { x, y }: Way): number =>
    x > 0 ? box.x - from.x - from.width : x < 0 ? from.x - box.x - box.width : y > 0 ? box.y - from.y - from.height : from.y - box.y - box.height;

const moved = (box: Box, by: Way | undefined): Box => (by ? { ...box, x: box.x + by.x, y: box.y + by.y } : box);

/** A card that grew from what it `was` and pushes to all sides, or to one. */
interface Push { from: Box; was: Box; side?: Way; clear?: number }

/** How far each card goes, and which way: away from the opened card as it lay `closed`, so none ever changes its mind on the way. */
export const waysAside = (open: Box, closed: Box, others: ReadonlyMap<string, Box>): Map<string, Way> => pushAll([{ from: open, was: closed }], others);

/** How far each card goes that lies on the edge of another: to the right or down, off the one it lies on. */
export function waysOff(cards: ReadonlyMap<string, Box>): Map<string, Way> {
    const ways = new Map<string, Way>();
    // One that slid off may come to lie on the next. A crowd that never comes to rest stays as it is by then.
    for (let turns = 8, now = cards; turns > 0; turns--) {
        const more = pushAll(onEdges(now), now);
        if (!more.size) break;
        for (const [id, { x, y }] of more) {
            const before = ways.get(id) ?? { x: 0, y: 0 };
            ways.set(id, { x: before.x + x, y: before.y + y });
        }
        now = allMoved(cards, ways);
    }
    return ways;
}

const allMoved = (cards: ReadonlyMap<string, Box>, ways: ReadonlyMap<string, Way>): Map<string, Box> => new Map([...cards].map(([id, box]) => [id, moved(box, ways.get(id))]));

/** What pushes there where a card lies on the edge of another. */
function onEdges(cards: ReadonlyMap<string, Box>): Push[] {
    const pushing: Push[] = [];
    const across = [...cards.values()].sort((a, b) => a.x - b.x);
    for (const [at, one] of across.entries()) {
        for (const next of across.slice(at + 1)) {
            if (next.x >= one.x + one.width) break;
            const [upper, lower] = one.y <= next.y ? [one, next] : [next, one];
            const wide = Math.min(one.x + one.width, next.x + next.width) - next.x;
            const high = Math.min(upper.y + upper.height, lower.y + lower.height) - lower.y;
            if (high <= 0) continue;
            // The short way, as if the one it lies on had grown to there from where they were apart.
            const [right, down] = [wide / Math.min(one.width, next.width), high / Math.min(upper.height, lower.height)];
            if (Math.min(right, down) > MEANT) continue;
            pushing.push(right <= down
                ? { from: one, was: { ...one, width: next.x - APART - one.x }, side: SIDES[0], clear: APART }
                : { from: upper, was: { ...upper, height: lower.y - APART - upper.y }, side: SIDES[1], clear: APART });
        }
    }
    return pushing;
}

function pushAll(pushing: Push[], others: ReadonlyMap<string, Box>): Map<string, Way> {
    const ways = new Map<string, Way>();
    // Each push goes on one way only, away from where it began, so this ends; the bound is for a crowd that lies all over itself.
    for (let turns = others.size * 4; pushing.length && turns > 0; turns--) {
        const { from, was, side: pushed, clear = CLEAR } = pushing.shift()!;
        for (const [id, rest] of others) {
            if (rest === was) continue;
            const side = pushed ?? SIDES.reduce((best, next) => (beyond(was, rest, next) > beyond(was, rest, best) ? next : best));
            const apart = beyond(was, rest, side);
            // One pushed by a card goes along with it only from behind it.
            if (pushed && apart < 0) continue;
            const room = apart < 0 ? clear : Math.min(clear, apart);
            const now = moved(rest, ways.get(id));
            if (SIDES.some((way) => beyond(from, now, way) >= (way === side ? room : 0))) continue;
            const by = room - beyond(from, now, side);
            const before = ways.get(id) ?? { x: 0, y: 0 };
            const way = { x: before.x + side.x * by, y: before.y + side.y * by };
            ways.set(id, way);
            pushing.push({ from: moved(rest, way), was: rest, side, clear });
        }
    }
    return ways;
}

interface Pushed { card: HTMLElement; at: Way; speed: Way; to: Way }

const pushed = new Map<string, Pushed>();
/** The card that pushes, and its size while it was closed. It pushes until it has folded up again. */
let opened: { id: string; card: HTMLElement; width: number; height: number } | null = null;

/** What of a card is moved: its frame, or where it has none (a speaker, a group) the card itself, which nothing else transforms. */
export const cardIn = (root: HTMLElement | null): HTMLElement | null => (root?.style.display === 'contents' ? root.firstElementChild as HTMLElement | null : root);
/** A frame has its place in its `transform`, so it goes aside by the other property. */
const draw = ({ card, at }: Pushed): void => {
    const [x, y] = [`${at.x.toFixed(2)}px`, `${at.y.toFixed(2)}px`];
    if (card.dataset.canvasNodeRoot) card.style.setProperty('translate', `${x} ${y}`);
    else card.style.setProperty('transform', `translate(${x}, ${y})`);
};

type Laid = Box & { card: HTMLElement };

/** Every card of this level but those in the hand, by its place in the patch and its size on screen, the opened one by the size it had closed. Read in one pass: a patch may have a thousand. */
function cardsLaid(): Map<string, Laid> {
    const { nodes, selectedNodeIds } = useGraphStore.getState();
    const { isDragging } = useCanvasStore.getState();
    const laid = new Map<string, Laid>();
    for (const root of document.querySelectorAll<HTMLElement>('[data-canvas-node-root]')) {
        const id = root.dataset.canvasNodeRoot!;
        const [node, card] = [nodes.get(id), cardIn(root)];
        if (!node || !card || (isDragging && selectedNodeIds.has(id))) continue;
        const { width, height } = opened?.id === id ? opened : { width: card.offsetWidth, height: card.offsetHeight };
        laid.set(id, { ...node.position, width, height, card });
    }
    return laid;
}

/** How far from its place this card is drawn. */
export const asideOf = (id: string): Way => pushed.get(id)?.at ?? { x: 0, y: 0 };

/** The hand takes these cards: they are put where they are seen, so from here nothing holds them aside. */
function putBack(ids: Iterable<string>): void {
    for (const id of ids) {
        const card = pushed.get(id)?.card;
        card?.style.removeProperty(card.dataset.canvasNodeRoot ? 'translate' : 'transform');
        pushed.delete(id);
    }
}

/** Let the cards step aside until the canvas goes. `follow` is called whenever one has moved, for the cables that end in it. */
export function stepAside(follow: () => void): () => void {
    let stop: (() => void) | null = null;
    /** The cards as they were put, and how far each slides off the edge of another. Read again when one was moved, came, went or has another size. */
    let laid: Map<string, Laid> | null = null;
    let off = new Map<string, Way>();
    /** What was here before: a card that comes is at its place at once, and does not swing there. */
    let known: ReadonlySet<string> = new Set();
    const sizes = new WeakMap<Element, Pick<Box, 'width' | 'height'>>();

    const step = (seconds: number): boolean => {
        const calm = prefersReducedMotion();
        let moving = false;
        for (const [id, one] of pushed) {
            for (const axis of ['x', 'y'] as const) {
                const [left, speed] = calm ? [0, 0] : stepSpring(one.at[axis] - one.to[axis], one.speed[axis], seconds, RESPONSE, DAMPING);
                const still = Math.abs(left) < 0.2 && Math.abs(speed) < 4;
                one.at[axis] = one.to[axis] + (still ? 0 : left);
                one.speed[axis] = still ? 0 : speed;
                if (!still) moving = true;
            }
            if (one.at.x || one.at.y || one.to.x || one.to.y || one.speed.x || one.speed.y) draw(one);
            else putBack([id]);
        }
        follow();
        if (!moving) stop = null;
        return !moving;
    };

    const read = () => {
        laid = cardsLaid();
        off = waysOff(laid);
        for (const { card, width, height } of laid.values()) {
            if (!sizes.has(card)) resting.observe(card);
            sizes.set(card, { width, height });
        }
        return laid;
    };

    /** Where each card goes now. The edge of one that `grows` pushes them along: none is ever behind it. */
    const aim = (grows = false) => {
        const cards = laid ?? read();
        const ways = new Map(off);
        const node = opened && useGraphStore.getState().nodes.get(opened.id);
        if (opened && node && opened.card.isConnected) {
            const { id, card, width, height } = opened;
            const lying = allMoved(cards, off);
            const closed = lying.get(id) ?? { ...node.position, width, height };
            lying.delete(id);
            for (const [other, { x, y }] of waysAside({ ...closed, width: card.offsetWidth, height: card.offsetHeight }, closed, lying)) {
                const slid = off.get(other) ?? { x: 0, y: 0 };
                ways.set(other, { x: slid.x + x, y: slid.y + y });
            }
        }
        for (const [id, one] of pushed) if (!ways.has(id)) one.to = { x: 0, y: 0 };
        for (const [id, to] of ways) {
            const one = pushed.get(id);
            const before = one?.card;
            const { card } = cards.get(id)!;
            const next: Pushed = one ? Object.assign(one, { to, card }) : { card, to, at: known.has(id) ? { x: 0, y: 0 } : { ...to }, speed: { x: 0, y: 0 } };
            pushed.set(id, next);
            // One that is new here is there at once: the cables ask where it is before the next frame, and keep that.
            if (next.card !== before) draw(next);
            if (!grows) continue;
            for (const axis of ['x', 'y'] as const) {
                const way = Math.sign(to[axis]);
                const left = way * (to[axis] - next.at[axis]);
                if (left <= 0) continue;
                next.at[axis] = to[axis];
                // As fast as the edge that hit it, so it swings a little ahead of an edge that slows down.
                next.speed[axis] = way * Math.max(way * next.speed[axis], Math.min(FASTEST, left * 60));
            }
            draw(next);
        }
        known = new Set([...known, ...cards.keys()]);
        if (pushed.size) stop ??= everyFrame(step);
    };
    const aimed = () => aim();
    /** At once while a card is carried: it is in the hand, and the others are not. */
    const aimSoon = () => {
        if (useCanvasStore.getState().isDragging) aim();
        else whenLetGo(aimed);
    };
    const again = () => {
        laid = null;
        aimSoon();
    };
    let coming = 0;
    /** One that came or went is on screen, or off it, by the next frame. */
    const againSoon = () => {
        cancelAnimationFrame(coming);
        coming = requestAnimationFrame(again);
    };

    /** A card at rest that has another size: it learnt of its device, a wire came or went. */
    const resting = new ResizeObserver((seen) => {
        const grew = seen.some(({ target }) => {
            const { width, height } = sizes.get(target) ?? { width: 0, height: 0 };
            const { offsetWidth, offsetHeight } = target as HTMLElement;
            return target !== opened?.card && target.isConnected && (offsetWidth !== width || offsetHeight !== height);
        });
        if (grew) again();
    });
    const sized = new ResizeObserver(() => {
        if (opened && useCanvasStore.getState().openNodeId !== opened.id && opened.card.offsetHeight <= opened.height + 1 && opened.card.offsetWidth <= opened.width + 1) letGo();
        const folding = useCanvasStore.getState().openNodeId !== opened?.id;
        if (folding) aimSoon();
        else aim(true);
    });
    const letGo = () => {
        sized.disconnect();
        opened = laid = null;
    };
    const open = (id: string) => {
        const card = cardIn(document.querySelector<HTMLElement>(`[data-canvas-node-root="${CSS.escape(id)}"]`));
        if (!card) return;
        // Opened again before it was closed: its size now is not the one it has at rest.
        const { width, height } = opened?.id === id ? opened : { width: card.offsetWidth, height: card.offsetHeight };
        letGo();
        opened = { id, card, width, height };
        sized.observe(card);
    };

    const offs = [
        useCanvasStore.subscribe((now, before) => {
            if (now.openNodeId !== before.openNodeId && now.openNodeId) open(now.openNodeId);
            if (now.isDragging && !before.isDragging) putBack(useGraphStore.getState().selectedNodeIds);
            if (now.isDragging !== before.isDragging) again();
        }),
        useGraphStore.subscribe((now, before) => {
            if (now.nodes === before.nodes) return;
            if (now.nodes.size !== before.nodes.size) {
                againSoon();
                return;
            }
            const carried = useCanvasStore.getState().isDragging ? now.selectedNodeIds : null;
            let [put, carries] = [false, false];
            // A dial that turns moves no card.
            for (const [id, { position }] of now.nodes) {
                const was = before.nodes.get(id)?.position;
                if (!was || (was.x === position.x && was.y === position.y)) continue;
                if (carried?.has(id)) carries = true;
                else put = true;
            }
            if (put) again();
            else if (carries && opened) aim();
        }),
        // Another level has other cards.
        useCanvasNavigationStore.subscribe((now, before) => {
            if (now.currentViewNodeId === before.currentViewNodeId) return;
            letGo();
            putBack([...pushed.keys()]);
            known = new Set();
            againSoon();
        }),
    ];
    againSoon();
    return () => {
        for (const one of offs) one();
        cancelAnimationFrame(coming);
        letGo();
        resting.disconnect();
        stop?.();
        putBack([...pushed.keys()]);
    };
}
