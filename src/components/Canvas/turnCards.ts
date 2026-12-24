/**
 * How each card looks from how far away it is seen: from a little further its name
 * is louder, and from where nothing on it could be read it is a tile (`FarCards.tsx`).
 *
 * A card that is to look different is painted anew. A hundred at once is a picture that
 * stands still, in the middle of the movement that asked for it. So they turn one after
 * the other, a few with each frame, and those nearest to the hand first.
 */

import { restCards } from '../../motion/live';
import { everyFrame } from '../../motion/spring';
import { useCanvasStore, type Flight } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { farness, isFar } from './farness';
import { tileOf } from './stepAside';

/** So many turn with each frame. */
const AT_ONCE = 6;

type View = { zoom: number; flight: Flight | null };

const rootsIn = (layer: ParentNode) => layer.querySelectorAll<HTMLElement>('[data-canvas-node-root]');
const lookFrom = (zoom: number): string => (isFar(zoom) ? 'tile' : `${farness(zoom) ?? ''}`);
/** In flight those in sight near by are drawn all the way, and the others are tiles. */
const lookOf = (root: HTMLElement, { zoom, flight }: View): string => lookFrom(!flight ? zoom : flight.ids.has(root.dataset.canvasNodeRoot!) ? flight.near : flight.far);

/** A tile is seen while its card is not. In flight it lies over a card that is drawn until half way. */
function showTile(root: HTMLElement, { zoom, flight }: View): void {
    tileOf(root.dataset.canvasNodeRoot!)?.toggleAttribute('data-open', root.dataset.afar !== 'tile' && !(flight && isFar(zoom)));
}

/** For tiles that were just made. */
export function showTiles(): void {
    for (const root of rootsIn(document)) showTile(root, useCanvasStore.getState());
}

/** Turn the cards of `layer` as the canvas is zoomed. `meet` is for cards that are new there: they come as they are to be. */
export function turnCards(layer: HTMLElement): { meet(): void; stop(): void } {
    const met = new WeakSet<HTMLElement>();
    /** The place on the canvas that stays where it is while it is zoomed. */
    let hand = { x: 0, y: 0 };
    let stop: (() => void) | null = null;

    const late = (view: View) => [...rootsIn(layer)].filter((root) => (root.dataset.afar ?? '') !== lookOf(root, view));
    const turn = (root: HTMLElement, view: View) => {
        const look = lookOf(root, view);
        if (look) root.dataset.afar = look;
        else delete root.dataset.afar;
        showTile(root, view);
    };
    const tiled = (now: boolean) => {
        restCards(now);
        if (useCanvasStore.getState().tiled !== now) useCanvasStore.setState({ tiled: now });
    };
    const some = (): boolean => {
        const view = useCanvasStore.getState();
        const { nodes } = useGraphStore.getState();
        const away = (root: HTMLElement) => {
            const { x, y } = nodes.get(root.dataset.canvasNodeRoot!)?.position ?? hand;
            return Math.hypot(x - hand.x, y - hand.y);
        };
        const left = late(view).map((root) => ({ root, away: away(root) })).sort((a, b) => a.away - b.away);
        for (const { root } of left.splice(0, AT_ONCE)) turn(root, view);
        if (left.length) return false;
        stop = null;
        tiled(view.flight !== null || isFar(view.zoom));
        return true;
    };

    const off = useCanvasStore.subscribe((view, before) => {
        const { zoom, pan, flight } = view;
        if (zoom === before.zoom && flight === before.flight) return;
        if (flight) {
            if (flight !== before.flight) {
                tiled(true);
                for (const root of late(view)) turn(root, view);
            }
            if (flight !== before.flight || isFar(zoom) !== isFar(before.zoom)) for (const root of rootsIn(layer)) showTile(root, view);
            return;
        }
        if (zoom !== before.zoom) hand = { x: (pan.x - before.pan.x) / (before.zoom - zoom), y: (pan.y - before.pan.y) / (before.zoom - zoom) };
        if (!before.flight && lookFrom(zoom) === lookFrom(before.zoom)) return;
        if (isFar(zoom)) tiled(true);
        stop ??= everyFrame(some);
    });
    return {
        meet() {
            const view = useCanvasStore.getState();
            for (const root of rootsIn(layer)) if (!met.has(root)) {
                met.add(root);
                turn(root, view);
            }
            if (isFar(view.zoom)) tiled(true);
        },
        stop() {
            off();
            stop?.();
            tiled(false);
        },
    };
}
