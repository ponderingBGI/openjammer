/**
 * Which cards can be seen: those the window shows, not under the dock, not as tiles from
 * far away, and none while something else has the canvas's place. The faces of the
 * others neither ask the engine for what they show nor draw it (`core/inSight.ts`).
 *
 * A card is heard from a little before it comes into sight, so that it is seen as it is
 * now, and goes on for a moment after it has left: what slides over it is on its way.
 */

import { useLayoutEffect, useState, type ReactNode } from 'react';
import { SightContext, type Sight } from '../../core/inSight';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { coversCanvas, useUiViewStore } from '../../store/uiViewStore';
import { isFar } from './farness';

/** So far beside the window a card counts as in sight, in pixels of the screen: it may be pushed aside, and the hand is fast. */
const BESIDE = 260;
const LINGERS_MS = 700;
/** A card is taken for as large as this until it is measured. */
const LARGE = { width: 640, height: 640 };

class CardSight implements Sight {
    seen = true;
    size = LARGE;
    leaves: ReturnType<typeof setTimeout> | null = null;
    readonly id: string;
    private readonly told = new Set<() => void>();

    constructor(id: string) {
        this.id = id;
    }

    subscribe(changed: () => void): () => void {
        this.told.add(changed);
        return () => { this.told.delete(changed); };
    }

    turn(seen: boolean): void {
        if (this.seen === seen) return;
        this.seen = seen;
        for (const tell of [...this.told]) tell();
    }

    /** It is seen from now on, or no longer in a moment. */
    is(inSight: boolean): void {
        if (inSight || !this.seen) {
            if (this.leaves !== null) clearTimeout(this.leaves);
            this.leaves = null;
            if (inSight) this.turn(true);
        } else this.leaves ??= setTimeout(() => {
            this.leaves = null;
            this.turn(false);
        }, LINGERS_MS);
    }
}

const cards = new Set<CardSight>();

function inSight(card: CardSight): boolean {
    const { pan, zoom, flight, canvasRect, underDock } = useCanvasStore.getState();
    const { surface } = useUiViewStore.getState();
    // Among the songs this one is a sheet, and is seen.
    if (document.hidden || (surface !== 'songs' && coversCanvas(surface))) return false;
    // Before anything was measured nobody knows.
    if (!canvasRect.width || !canvasRect.height) return true;
    if (isFar(zoom) && !flight) return false;
    const node = useGraphStore.getState().nodes.get(card.id);
    if (!node) return true;
    const [x, y] = [node.position.x * zoom + pan.x, node.position.y * zoom + pan.y];
    const within = ({ width, height }: { width: number; height: number }) =>
        x < canvasRect.width + BESIDE && y < canvasRect.height - underDock + BESIDE && x + width * zoom > -BESIDE && y + height * zoom > -BESIDE;
    if (within(card.size)) return true;
    // Before it is let go it is measured: it may have unfolded.
    if (card.seen && card.leaves === null) {
        const drawn = document.querySelector<HTMLElement>(`[data-canvas-node-root="${CSS.escape(card.id)}"] > *`);
        if (drawn?.offsetWidth) card.size = { width: Math.max(LARGE.width, drawn.offsetWidth), height: Math.max(LARGE.height, drawn.offsetHeight) };
        return within(card.size);
    }
    return false;
}

const lookAtAll = () => { for (const card of cards) card.is(inSight(card)); };

let stop: (() => void) | null = null;
function watch(): () => void {
    const offs = [
        useCanvasStore.subscribe((now, before) => {
            if (now.pan !== before.pan || now.zoom !== before.zoom || now.flight !== before.flight || now.canvasRect !== before.canvasRect || now.underDock !== before.underDock) lookAtAll();
        }),
        useGraphStore.subscribe((now, before) => { if (now.nodes !== before.nodes) lookAtAll(); }),
        useUiViewStore.subscribe((now, before) => { if (now.surface !== before.surface) lookAtAll(); }),
    ];
    document.addEventListener('visibilitychange', lookAtAll);
    return () => {
        offs.forEach((off) => off());
        document.removeEventListener('visibilitychange', lookAtAll);
    };
}

/** The card of a node, whose face knows whether it is in sight. */
export function CardInSight({ id, children }: { id: string; children: ReactNode }) {
    const [sight] = useState(() => new CardSight(id));
    useLayoutEffect(() => {
        cards.add(sight);
        stop ??= watch();
        // The effects of its face run after this one and find it as it is.
        sight.seen = inSight(sight);
        return () => {
            cards.delete(sight);
            if (sight.leaves !== null) clearTimeout(sight.leaves);
            sight.leaves = null;
            if (cards.size) return;
            stop?.();
            stop = null;
        };
    }, [sight]);
    return <SightContext value={sight}>{children}</SightContext>;
}
