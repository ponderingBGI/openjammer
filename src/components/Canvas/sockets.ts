/**
 * Where the cards of the canvas and their sockets are, for the cables that end
 * in the ones and go around the others. Each is measured on the page once and goes with its card from then on: a card
 * that is carried, glides or steps aside isn't measured again, only one that is
 * drawn another way.
 */

import { useCallback, useEffect, useLayoutEffect, useReducer, useState, type RefObject } from 'react';
import type { GraphNode, Position } from '../../engine/types';
import type { CardBox } from '../../utils/spawnPlacement';
import { getPortPosition as reckoned } from '../../utils/portPositions';
import { asideOf, cardIn } from './stepAside';

type Cards = ReadonlyMap<string, GraphNode>;

function onlyMoved(was: GraphNode, now: GraphNode): boolean {
    const a = was as unknown as Record<string, unknown>;
    const b = now as unknown as Record<string, unknown>;
    for (const key in a) {
        if (key !== 'position' && a[key] !== b[key]) return false;
    }
    for (const key in b) {
        if (key !== 'position' && !(key in a)) return false;
    }
    return true;
}

interface LevelMetrics {
    readonly left: number;
    readonly top: number;
    readonly scale: number;
}

export class Sockets {
    readonly #level: () => HTMLElement | null;
    /** The cards as they are on the page. */
    #there: Cards = new Map();
    /** Their elements, found in one pass: a patch may have a thousand. */
    #roots: Map<string, HTMLElement> | null = null;
    /** By card, how far each of its sockets is from where the card is. */
    readonly #from = new Map<string, Map<string, Position>>();
    /** By card, how far what is seen of it is from where it is, and its size. */
    readonly #boxes = new Map<string, CardBox>();
    /** The cards whose size is watched, by their elements. */
    readonly #watched = new Map<Element, string>();
    #sizes: ResizeObserver | null = null;

    constructor(level: () => HTMLElement | null) {
        this.#level = level;
    }

    /** These are on the page now. Says whether one is new, gone or drawn another way, so that its sockets may be elsewhere on it. */
    drawn(cards: Cards): boolean {
        let structural = cards.size !== this.#there.size;
        let other = structural;
        for (const [id, card] of cards) {
            const was = this.#there.get(id);
            if (was === card || (was && onlyMoved(was, card))) continue;
            if (!was || was.type !== card.type || was.pluginId !== card.pluginId || !this.#roots?.has(id)) structural = true;
            this.forget([id]);
            other = true;
        }
        this.#there = cards;
        if (!other) return false;
        if (structural || !this.#roots) {
            this.#roots = null;
            this.#watch();
        }
        return true;
    }

    /** Refresh mounted card roots when viewport culling mounts or unmounts cards without changing the graph map. */
    mounted(): boolean {
        const before = this.#roots;
        this.#roots = null;
        const after = this.#cards();
        let changed = !before || before.size !== after.size;
        if (!changed && before) {
            for (const [id, el] of after) {
                if (before.get(id) !== el) {
                    changed = true;
                    break;
                }
            }
        }
        if (!changed) return false;
        for (const [id, el] of after) {
            if (before?.get(id) !== el) {
                this.#from.delete(id);
                this.#boxes.delete(id);
            }
        }
        this.#watch();
        return true;
    }

    /** The sockets of these cards may be elsewhere on them, or those of all. */
    forget(cards?: Iterable<string>): void {
        if (!cards) {
            this.#from.clear();
            this.#boxes.clear();
            return;
        }
        for (const id of cards) {
            this.#from.delete(id);
            this.#boxes.delete(id);
        }
    }

    /** Tells which cards got another size, until it is stopped. */
    watch(resized: (cards: string[]) => void): () => void {
        const sizes = this.#sizes = new ResizeObserver((seen) => resized(seen.flatMap(({ target }) => this.#watched.get(target) ?? [])));
        this.#watch();
        return () => {
            sizes.disconnect();
            this.#sizes = null;
            this.#watched.clear();
        };
    }

    #watch(): void {
        if (!this.#sizes) return;
        const now = new Map<Element, string>();
        for (const [id, root] of this.#cards()) now.set(cardIn(root) ?? root, id);
        for (const card of this.#watched.keys()) if (!now.has(card)) { this.#sizes.unobserve(card); this.#watched.delete(card); }
        for (const [card, id] of now) if (!this.#watched.has(card)) { this.#watched.set(card, id); this.#sizes.observe(card); }
    }

    #cards(): Map<string, HTMLElement> {
        if (this.#roots) return this.#roots;
        const roots = new Map<string, HTMLElement>();
        const list = this.#level()?.querySelectorAll<HTMLElement>('[data-canvas-node-root]');
        if (list) {
            for (let i = 0; i < list.length; i++) {
                const root = list[i]!;
                roots.set(root.dataset.canvasNodeRoot!, root);
            }
        }
        this.#roots = roots;
        return roots;
    }

    #levelMetrics(): LevelMetrics | null {
        const level = this.#level();
        if (!level) return null;
        const paper = level.getBoundingClientRect();
        return { left: paper.left, top: paper.top, scale: paper.width / level.offsetWidth || 1 };
    }

    /** Previously measured card boxes in memory (zero DOM reads; safe to consult during render). */
    cachedBoxes(): ReadonlyMap<string, CardBox> {
        return this.#boxes;
    }

    /** What is seen of each card on the page, where it is drawn next. */
    boxes(cards: Cards): Map<string, CardBox> {
        const boxes = new Map<string, CardBox>();
        let metrics: LevelMetrics | null | undefined;
        for (const { id, position } of cards.values()) {
            const aside = asideOf(id);
            let box = this.#boxes.get(id);
            if (!box) {
                if (metrics === undefined) metrics = this.#levelMetrics();
                box = (metrics ? this.#measureCard(id, aside, metrics) : null) ?? undefined;
            }
            if (box) boxes.set(id, { ...box, x: position.x + aside.x + box.x, y: position.y + aside.y + box.y });
        }
        return boxes;
    }

    /** The middle of a socket, with its card where it is drawn next. Null when it is not on the page. */
    at(card: GraphNode, port: string): Position | null {
        const aside = asideOf(card.id);
        const from = this.#from.get(card.id)?.get(port) ?? this.#measure(card.id, port, aside);
        return from && { x: card.position.x + aside.x + from.x, y: card.position.y + aside.y + from.y };
    }

    /** Where an element of a card is against where the card is. */
    #within(element: Element, id: string, aside: Position, metrics?: LevelMetrics | null): CardBox | null {
        const card = this.#there.get(id);
        const m = metrics ?? this.#levelMetrics();
        if (!m || !card) return null;
        // Against the level as it is drawn, also while it is flown through.
        const box = element.getBoundingClientRect();
        return {
            x: (box.left - m.left) / m.scale - card.position.x - aside.x,
            y: (box.top - m.top) / m.scale - card.position.y - aside.y,
            width: box.width / m.scale,
            height: box.height / m.scale,
        };
    }

    #measureCard(id: string, aside: Position, metrics?: LevelMetrics | null): CardBox | null {
        const root = this.#cards().get(id);
        const box = root ? this.#within(cardIn(root) ?? root, id, aside, metrics) : null;
        if (!box?.width) return null;
        this.#boxes.set(id, box);
        return box;
    }

    #measure(id: string, port: string, aside: Position): Position | null {
        const root = this.#cards().get(id);
        const find = (name: string) => root?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"][data-port-id="${CSS.escape(name)}"]`);
        const socket = find(port);
        // A cable of several wires goes into the card at one socket, and from there to the dials under it.
        const box = socket && this.#within((socket.dataset.goesIn && find(socket.dataset.goesIn)) || socket, id, aside);
        if (!box) return null;
        const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        let all = this.#from.get(id);
        if (!all) this.#from.set(id, (all = new Map()));
        all.set(port, from);
        return from;
    }
}

/**
 * The cards that are drawn and their sockets. `at` and `boxes` are other
 * functions whenever one of them is elsewhere. The cards are drawn before they can be measured, so
 * after a change the canvas is drawn twice, before anything of it is painted.
 */
export function useSockets(level: RefObject<HTMLElement | null>, cards: Cards, cables: number) {
    const [sockets] = useState(() => new Sockets(() => level.current));
    const [turn, again] = useReducer((turns: number) => turns + 1, 0);
    const forget = useCallback((ids?: Iterable<string>) => {
        sockets.forget(ids);
        again();
    }, [sockets]);
    useLayoutEffect(() => { if (sockets.drawn(cards)) again(); }, [sockets, cards]);
    // A card at rest shows the sockets that have a cable.
    useLayoutEffect(() => forget(), [forget, cables]);
    useEffect(() => sockets.watch(forget), [sockets, forget]);
    useEffect(() => {
        let gone = false;
        void document.fonts?.ready.then(() => { if (!gone) forget(); });
        return () => { gone = true; };
    }, [forget]);
    const syncMounted = useCallback(() => {
        if (sockets.mounted()) again();
    }, [sockets]);
    const at = useCallback((nodeId: string, portId: string): Position | null => {
        const card = cards.get(nodeId);
        return card ? sockets.at(card, portId) ?? reckoned(card, portId) : null;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `turn` says that a socket was measured elsewhere
    }, [sockets, cards, turn]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as `at`
    const boxes = useCallback(() => sockets.boxes(cards), [sockets, cards, turn]);
    const cachedBoxes = useCallback(() => sockets.cachedBoxes(), [sockets]);
    return { at, boxes, cachedBoxes, forget, again, syncMounted };
}
