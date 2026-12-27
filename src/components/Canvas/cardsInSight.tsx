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
    observedEl: HTMLElement | null = null;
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
const cardByEl = new WeakMap<Element, CardSight>();
let sizeObserver: ResizeObserver | null = null;

function ensureSizeObserver(): ResizeObserver | null {
    if (sizeObserver || typeof ResizeObserver === 'undefined') return sizeObserver;
    sizeObserver = new ResizeObserver((entries) => {
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i]!;
            const card = cardByEl.get(entry.target);
            if (!card) continue;
            const box = entry.borderBoxSize?.[0];
            const width = box ? box.inlineSize : entry.contentRect.width;
            const height = box ? box.blockSize : entry.contentRect.height;
            if (width > 0) {
                card.size = { width: Math.max(LARGE.width, width), height: Math.max(LARGE.height, height) };
            }
        }
    });
    return sizeObserver;
}

function observeCardSize(card: CardSight): void {
    const observer = ensureSizeObserver();
    if (!observer || card.observedEl || typeof document === 'undefined') return;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(card.id) : card.id;
    const drawn = document.querySelector<HTMLElement>(`[data-canvas-node-root="${escaped}"] > *`);
    if (!drawn) return;
    card.observedEl = drawn;
    cardByEl.set(drawn, card);
    observer.observe(drawn);
}

function unobserveCardSize(card: CardSight): void {
    if (!card.observedEl) return;
    sizeObserver?.unobserve(card.observedEl);
    cardByEl.delete(card.observedEl);
    card.observedEl = null;
}

interface ViewportSnapshot {
    panX: number;
    panY: number;
    zoom: number;
    maxX: number;
    maxY: number;
    allHidden: boolean;
    allVisible: boolean;
    nodes: ReturnType<typeof useGraphStore.getState>['nodes'];
}

function readViewport(): ViewportSnapshot {
    const { pan, zoom, flight, canvasRect, underDock } = useCanvasStore.getState();
    const { surface } = useUiViewStore.getState();
    const nodes = useGraphStore.getState().nodes;
    // Among the songs this one is a sheet, and is seen.
    if (document.hidden || (surface !== 'songs' && coversCanvas(surface))) {
        return { panX: pan.x, panY: pan.y, zoom, maxX: 0, maxY: 0, allHidden: true, allVisible: false, nodes };
    }
    // Before anything was measured nobody knows.
    if (!canvasRect.width || !canvasRect.height) {
        return { panX: pan.x, panY: pan.y, zoom, maxX: 0, maxY: 0, allHidden: false, allVisible: true, nodes };
    }
    if (isFar(zoom) && !flight) {
        return { panX: pan.x, panY: pan.y, zoom, maxX: 0, maxY: 0, allHidden: true, allVisible: false, nodes };
    }
    return {
        panX: pan.x,
        panY: pan.y,
        zoom,
        maxX: canvasRect.width + BESIDE,
        maxY: canvasRect.height - underDock + BESIDE,
        allHidden: false,
        allVisible: false,
        nodes,
    };
}

function cardInViewport(card: CardSight, view: ViewportSnapshot): boolean {
    if (view.allHidden) return false;
    if (view.allVisible) return true;
    const node = view.nodes.get(card.id);
    if (!node) return true;
    const x = node.position.x * view.zoom + view.panX;
    const y = node.position.y * view.zoom + view.panY;
    return x < view.maxX && y < view.maxY && x + card.size.width * view.zoom > -BESIDE && y + card.size.height * view.zoom > -BESIDE;
}

const lookAtAll = () => {
    if (cards.size === 0) return;
    const view = readViewport();
    if (view.allHidden) {
        for (const card of cards) card.is(false);
        return;
    }
    if (view.allVisible) {
        for (const card of cards) card.is(true);
        return;
    }
    for (const card of cards) card.is(cardInViewport(card, view));
};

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
        observeCardSize(sight);
        // The effects of its face run after this one and find it as it is.
        sight.seen = cardInViewport(sight, readViewport());
        return () => {
            cards.delete(sight);
            unobserveCardSize(sight);
            if (sight.leaves !== null) clearTimeout(sight.leaves);
            sight.leaves = null;
            if (cards.size) return;
            stop?.();
            stop = null;
            sizeObserver?.disconnect();
            sizeObserver = null;
        };
    }, [sight]);
    return <SightContext value={sight}>{children}</SightContext>;
}
