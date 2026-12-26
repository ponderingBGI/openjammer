/**
 * Cards that are moved by something else than the hand glide to their new
 * place: the assistant makes room, an undo puts them back, someone else drags
 * one. The patch has the new places at once; only the picture catches up, and
 * the cables swing along (`cableMotion.ts`). What a hand holds is where the
 * hand is, and a card that has only just come is still finding its place.
 */

import { useLook } from '../../steps/look';
import { useEffect, useMemo, useState } from 'react';
import type { GraphNode } from '../../engine/types';
import { everyFrame, prefersReducedMotion, stepSpring } from '../../motion/spring';

type Cards = ReadonlyMap<string, GraphNode>;
/** How far a card still is from its place, and how fast it goes there. */
interface Way { x: number; y: number; vx: number; vy: number }
type Ways = ReadonlyMap<string, Way>;

const RESPONSE = 0.55;
/** A place rounded or measured again is no move. */
const LEAST = 2;
/** A whole song that is laid out anew is there at once. */
const MOST = 60;
/** How long a card has only just come, in milliseconds. */
const JUST = 400;
const NONE: Ways = new Map();
const NOBODY: ReadonlySet<string> = new Set();

/** The ways to go once the cards have the places of `now`: each from where it is seen. */
export function setOut(before: Cards, now: Cards, ways: Ways, held: boolean, came: ReadonlySet<string> = NOBODY): Ways {
    const next = new Map<string, Way>();
    for (const [id, node] of now) {
        const was = before.get(id);
        if (!was) continue;
        const way = ways.get(id);
        const by = { x: was.position.x - node.position.x, y: was.position.y - node.position.y };
        const moved = Math.hypot(by.x, by.y) >= LEAST;
        if (moved && (held || came.has(id))) continue;
        if (moved) next.set(id, { x: (way?.x ?? 0) + by.x, y: (way?.y ?? 0) + by.y, vx: way?.vx ?? 0, vy: way?.vy ?? 0 });
        else if (way) next.set(id, way);
    }
    return next.size && next.size <= MOST ? next : NONE;
}

/** The ways after `seconds` more; what has arrived has none. */
export function goOn(ways: Ways, seconds: number): Ways {
    const next = new Map<string, Way>();
    for (const [id, way] of ways) {
        const [x, vx] = stepSpring(way.x, way.vx, seconds, RESPONSE, 1);
        const [y, vy] = stepSpring(way.y, way.vy, seconds, RESPONSE, 1);
        if (Math.hypot(x, y) >= 0.3 || Math.hypot(vx, vy) >= 6) next.set(id, { x, y, vx, vy });
    }
    return next.size ? next : NONE;
}

/** The cards where they are seen now. `held`: a hand is moving some. */
export function useGlide(cards: Map<string, GraphNode>, held: boolean): Map<string, GraphNode> {
    const looked = useLook((state) => state.looked);
    const [seen, setSeen] = useState({ cards, ways: NONE, came: NOBODY, looked });
    let { ways } = seen;
    // In the render that has the new places, so no frame shows a card there and then back.
    if (seen.cards !== cards) {
        ways = prefersReducedMotion() || looked !== seen.looked ? NONE : setOut(seen.cards, cards, ways, held, seen.came);
        const more = [...cards.keys()].filter((id) => !seen.cards.has(id));
        // Another moment is there at once: no card goes a way through time.
        setSeen({ cards, ways, looked, came: more.length ? new Set([...seen.came, ...more]) : seen.came });
    }
    const { came } = seen;
    useEffect(() => {
        if (!came.size) return;
        const settled = setTimeout(() => setSeen((now) => ({ ...now, came: NOBODY })), JUST);
        return () => clearTimeout(settled);
    }, [came]);
    const going = ways.size > 0;
    useEffect(() => {
        if (!going) return;
        return everyFrame((seconds) => {
            setSeen((now) => ({ ...now, ways: goOn(now.ways, seconds) }));
            return false;
        });
    }, [going]);
    return useMemo(() => {
        if (!ways.size) return cards;
        const shown = new Map(cards);
        for (const [id, { x, y }] of ways) {
            const card = cards.get(id);
            if (card) shown.set(id, { ...card, position: { x: card.position.x + x, y: card.position.y + y } });
        }
        return shown;
    }, [cards, ways]);
}
