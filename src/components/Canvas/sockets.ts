/**
 * Where the sockets of the canvas are, for the cables that end in them. Each
 * is measured on the page once and goes with its card from then on: a card
 * that is carried, glides or steps aside has none of them measured again, only
 * one that is drawn another way.
 */

import { useCallback, useEffect, useLayoutEffect, useReducer, useState, type RefObject } from 'react';
import type { GraphNode, Position } from '../../engine/types';
import { getPortPosition as reckoned } from '../../utils/portPositions';
import { asideOf, cardIn } from './stepAside';

type Cards = ReadonlyMap<string, GraphNode>;

function onlyMoved(was: GraphNode, now: GraphNode): boolean {
    const keys = new Set([...Object.keys(was), ...Object.keys(now)] as (keyof GraphNode)[]);
    return [...keys].every((key) => key === 'position' || was[key] === now[key]);
}

export class Sockets {
    readonly #level: () => HTMLElement | null;
    /** The cards as they are on the page. */
    #there: Cards = new Map();
    /** Their elements, found in one pass: a patch may have a thousand. */
    #roots: Map<string, HTMLElement> | null = null;
    /** By card, how far each of its sockets is from where the card is. */
    readonly #from = new Map<string, Map<string, Position>>();
    /** The cards whose size is watched, by their elements. */
    readonly #watched = new Map<Element, string>();
    #sizes: ResizeObserver | null = null;

    constructor(level: () => HTMLElement | null) {
        this.#level = level;
    }

    /** These are on the page now. Says whether one is new, gone or drawn another way, so that its sockets may be elsewhere on it. */
    drawn(cards: Cards): boolean {
        let other = cards.size !== this.#there.size;
        for (const [id, card] of cards) {
            const was = this.#there.get(id);
            if (was === card || (was && onlyMoved(was, card))) continue;
            this.#from.delete(id);
            other = true;
        }
        this.#there = cards;
        if (!other) return false;
        this.#roots = null;
        this.#watch();
        return true;
    }

    /** The sockets of these cards may be elsewhere on them, or those of all. */
    forget(cards?: Iterable<string>): void {
        if (!cards) this.#from.clear();
        else for (const id of cards) this.#from.delete(id);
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
        const now = new Map([...this.#cards()].map(([id, root]) => [cardIn(root) ?? root, id] as const));
        for (const card of this.#watched.keys()) if (!now.has(card as HTMLElement)) { this.#sizes.unobserve(card); this.#watched.delete(card); }
        for (const [card, id] of now) if (!this.#watched.has(card)) { this.#watched.set(card, id); this.#sizes.observe(card); }
    }

    #cards(): Map<string, HTMLElement> {
        return (this.#roots ??= new Map([...this.#level()?.querySelectorAll<HTMLElement>('[data-canvas-node-root]') ?? []].map((root) => [root.dataset.canvasNodeRoot!, root])));
    }

    /** The middle of a socket, with its card where it is drawn next. Null when it is not on the page. */
    at(card: GraphNode, port: string): Position | null {
        const aside = asideOf(card.id);
        const from = this.#from.get(card.id)?.get(port) ?? this.#measure(card.id, port, aside);
        return from && { x: card.position.x + aside.x + from.x, y: card.position.y + aside.y + from.y };
    }

    #measure(id: string, port: string, aside: Position): Position | null {
        const [level, card, root] = [this.#level(), this.#there.get(id), this.#cards().get(id)];
        const find = (name: string) => root?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"][data-port-id="${CSS.escape(name)}"]`);
        const socket = find(port);
        if (!level || !card || !socket) return null;
        // A cable of several wires goes into the card at one socket, and from there to the dials under it.
        const goesIn = (socket.dataset.goesIn && find(socket.dataset.goesIn)) || socket;
        // Against the level as it is drawn, also while it is flown through.
        const [box, paper] = [goesIn.getBoundingClientRect(), level.getBoundingClientRect()];
        const scale = paper.width / level.offsetWidth || 1;
        const from = {
            x: (box.left + box.width / 2 - paper.left) / scale - card.position.x - aside.x,
            y: (box.top + box.height / 2 - paper.top) / scale - card.position.y - aside.y,
        };
        const all = this.#from.get(id) ?? new Map<string, Position>();
        this.#from.set(id, all.set(port, from));
        return from;
    }
}

/**
 * The sockets of the cards that are drawn. `at` is another function whenever
 * one of them is elsewhere. The cards are drawn before they can be measured, so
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
    const at = useCallback((nodeId: string, portId: string): Position | null => {
        const card = cards.get(nodeId);
        return card ? sockets.at(card, portId) ?? reckoned(card, portId) : null;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `turn` says that a socket was measured elsewhere
    }, [sockets, cards, turn]);
    return { at, forget, again };
}
