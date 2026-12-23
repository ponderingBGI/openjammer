/**
 * Cards step aside for the one that is opened. As it unfolds it pushes the
 * cards beside it out of its way, and those the ones behind them; as it closes
 * they come back. Only on screen: where a card lies in the patch does not
 * change, and there is nothing to undo. A card taken by the hand from where it
 * was pushed to is at that place from then on.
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

/** How far each card goes, and which way: away from the opened card as it lay `closed`, so none ever changes its mind on the way. */
export function waysAside(open: Box, closed: Box, others: ReadonlyMap<string, Box>): Map<string, Way> {
    const ways = new Map<string, Way>();
    const pushing: Array<{ from: Box; was: Box; side?: Way }> = [{ from: open, was: closed }];
    // Each push goes on one way only, away from where it began, so this ends; the bound is for a crowd that lies all over itself.
    for (let turns = others.size * 4; pushing.length && turns > 0; turns--) {
        const { from, was, side: pushed } = pushing.shift()!;
        for (const [id, rest] of others) {
            if (rest === was) continue;
            const side = pushed ?? SIDES.reduce((best, next) => (beyond(was, rest, next) > beyond(was, rest, best) ? next : best));
            const apart = beyond(was, rest, side);
            // One pushed by a card goes along with it only from behind it.
            if (pushed && apart < 0) continue;
            const room = apart < 0 ? CLEAR : Math.min(CLEAR, apart);
            const now = moved(rest, ways.get(id));
            if (SIDES.some((way) => beyond(from, now, way) >= (way === side ? room : 0))) continue;
            const by = room - beyond(from, now, side);
            const before = ways.get(id) ?? { x: 0, y: 0 };
            const way = { x: before.x + side.x * by, y: before.y + side.y * by };
            ways.set(id, way);
            pushing.push({ from: moved(rest, way), was: rest, side });
        }
    }
    return ways;
}

interface Pushed { card: HTMLElement; at: Way; speed: Way; to: Way }

const pushed = new Map<string, Pushed>();
/** The card that pushes, and its size while it was closed. It pushes until it has folded up again. */
let opened: { id: string; card: HTMLElement; width: number; height: number } | null = null;

/** What of a card is moved: its frame, or where it has none (a speaker, a group) the card itself, which nothing else transforms. */
const cardIn = (root: HTMLElement | null): HTMLElement | null => (root?.style.display === 'contents' ? root.firstElementChild as HTMLElement | null : root);
/** A frame has its place in its `transform`, so it goes aside by the other property. */
const draw = ({ card, at }: Pushed): void => {
    const [x, y] = [`${at.x.toFixed(2)}px`, `${at.y.toFixed(2)}px`];
    if (card.dataset.canvasNodeRoot) card.style.setProperty('translate', `${x} ${y}`);
    else card.style.setProperty('transform', `translate(${x}, ${y})`);
};

/** Every card of this level but these, by its place in the patch and its size on screen. Read in one pass: a patch may have a thousand. */
function cardsBeside(but: ReadonlySet<string>): Map<string, Box & { card: HTMLElement }> {
    const { nodes } = useGraphStore.getState();
    const beside = new Map<string, Box & { card: HTMLElement }>();
    for (const root of document.querySelectorAll<HTMLElement>('[data-canvas-node-root]')) {
        const id = root.dataset.canvasNodeRoot!;
        const [node, card] = [nodes.get(id), cardIn(root)];
        if (node && card && !but.has(id)) beside.set(id, { ...node.position, width: card.offsetWidth, height: card.offsetHeight, card });
    }
    return beside;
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
    /** What lies beside the opened card. It is read again when a card was moved, came or went. */
    let beside: ReturnType<typeof cardsBeside> | null = null;

    const step = (seconds: number): boolean => {
        const calm = prefersReducedMotion();
        const passed = Math.min(0.064, Math.max(0, seconds));
        let moving = false;
        for (const [id, one] of pushed) {
            for (const axis of ['x', 'y'] as const) {
                const [off, speed] = calm ? [0, 0] : stepSpring(one.at[axis] - one.to[axis], one.speed[axis], passed, RESPONSE, DAMPING);
                const still = Math.abs(off) < 0.2 && Math.abs(speed) < 4;
                one.at[axis] = one.to[axis] + (still ? 0 : off);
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

    /** Where each card goes now. The edge of one that `grows` pushes them along: none is ever behind it. */
    const aim = (grows = false) => {
        const node = opened && useGraphStore.getState().nodes.get(opened.id);
        let ways = new Map<string, Way>();
        if (opened && node && opened.card.isConnected) {
            const { id, card, width, height } = opened;
            const { isDragging } = useCanvasStore.getState();
            beside ??= cardsBeside(new Set([id, ...(isDragging ? useGraphStore.getState().selectedNodeIds : [])]));
            ways = waysAside({ ...node.position, width: card.offsetWidth, height: card.offsetHeight }, { ...node.position, width, height }, beside);
        }
        for (const [id, one] of pushed) if (!ways.has(id)) one.to = { x: 0, y: 0 };
        for (const [id, to] of ways) {
            const one = pushed.get(id);
            const { card } = beside!.get(id)!;
            const next: Pushed = one ? Object.assign(one, { to, card }) : { card, to, at: { x: 0, y: 0 }, speed: { x: 0, y: 0 } };
            pushed.set(id, next);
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
        if (pushed.size) stop ??= everyFrame(step);
    };
    const aimed = () => aim();
    /** At once while a card is carried: it is in the hand, and the others are not. */
    const aimSoon = () => {
        if (useCanvasStore.getState().isDragging) aim();
        else whenLetGo(aimed);
    };
    const again = () => {
        beside = null;
        aimSoon();
    };

    const sized = new ResizeObserver(() => {
        if (opened && useCanvasStore.getState().openNodeId !== opened.id && opened.card.offsetHeight <= opened.height + 1 && opened.card.offsetWidth <= opened.width + 1) letGo();
        const folding = useCanvasStore.getState().openNodeId !== opened?.id;
        if (folding) aimSoon();
        else aim(true);
    });
    const letGo = () => {
        sized.disconnect();
        opened = beside = null;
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
            if (!opened || now.nodes === before.nodes) return;
            // A dial that turns moves no card.
            const went = [...now.nodes].some(([id, { position }]) => {
                const was = before.nodes.get(id)?.position;
                return was && (was.x !== position.x || was.y !== position.y);
            });
            if (went) again();
            // One that came or went is on screen, or off it, by the next frame.
            else if (now.nodes.size !== before.nodes.size) requestAnimationFrame(again);
        }),
        // Another level has other cards.
        useCanvasNavigationStore.subscribe((now, before) => {
            if (now.currentViewNodeId === before.currentViewNodeId) return;
            letGo();
            putBack([...pushed.keys()]);
        }),
    ];
    return () => {
        for (const off of offs) off();
        letGo();
        stop?.();
        putBack([...pushed.keys()]);
    };
}
