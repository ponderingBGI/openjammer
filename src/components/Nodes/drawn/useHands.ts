/**
 * Hands on a picture that is played: a mouse, a pen, each finger. What a hand
 * comes down on sounds, one that slides plays what it comes to, however fast, and one that
 * goes lets go. The press is the picture's, so the card neither moves nor opens
 * with it.
 */

import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { KEY_VELOCITY } from '../../../core/coreKeys';

type Place = readonly [x: number, y: number];

interface Playing<T> {
    width: number;
    height: number;
    /** What is at a place, and whether two are one to the hand that slides from one to the other. */
    under: (at: Place) => T | null;
    same: (a: T, b: T) => boolean;
    /** A hand comes to it, at a place, so hard; and leaves it. */
    land: (on: T, at: Place, velocity: number) => void;
    lift: (on: T) => void;
    /** Where a hand is, playing or not, before anything sounds. */
    over?: (at: Place, playing: boolean) => void;
    /** How far apart the places are that a hand passes at once: with none only where it is seen counts. */
    passes?: number;
}

/** Where an event is on what it came to, in the units it is drawn in. */
export function placeOn({ clientX, clientY, currentTarget }: { clientX: number; clientY: number; currentTarget: Element }, width: number, height: number): Place {
    const box = currentTarget.getBoundingClientRect();
    return [((clientX - box.left) / (box.width || width)) * width, ((clientY - box.top) / (box.height || height)) * height];
}

export function useHands<T extends { velocity?: number }>(playing: Playing<T>) {
    const now = useRef(playing);
    useEffect(() => { now.current = playing; });
    /** What each hand is on, and where it was last. */
    const hands = useRef(new Map<number, { on: T | null; at: Place }>());
    const [near, setNear] = useState<T | null>(null);
    // What is still held when the card goes is let go: no pointer will lift there.
    useEffect(() => {
        const held = hands.current;
        return () => {
            for (const { on } of held.values()) if (on) now.current.lift(on);
            held.clear();
        };
    }, []);

    const placeOf = (event: PointerEvent) => placeOn(event, now.current.width, now.current.height);
    /** A pen says how hard it is pressed. */
    const velocityOf = (event: PointerEvent, on: T) => (event.pointerType === 'pen' && event.pressure > 0 ? 0.3 + 0.7 * event.pressure : on.velocity ?? KEY_VELOCITY);
    const nears = (on: T | null) => setNear((was) => (was && on && now.current.same(was, on) ? was : on));

    const down = (event: PointerEvent<Element>) => {
        if (event.button !== 0) return;
        const at = placeOf(event);
        now.current.over?.(at, false);
        const on = now.current.under(at);
        if (!on) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        hands.current.set(event.pointerId, { on, at });
        nears(on);
        now.current.land(on, at, velocityOf(event, on));
    };
    const move = (event: PointerEvent<Element>) => {
        const at = placeOf(event);
        const hand = hands.current.get(event.pointerId);
        now.current.over?.(at, hand !== undefined);
        nears(now.current.under(at));
        if (!hand) return;
        const { passes, same, under, land, lift } = now.current;
        const [[x, y], [toX, toY]] = [hand.at, at];
        const count = passes ? Math.max(1, Math.ceil(Math.hypot(toX - x, toY - y) / passes)) : 1;
        for (let i = 1; i <= count; i++) {
            const place: Place = [x + ((toX - x) * i) / count, y + ((toY - y) * i) / count];
            const on = under(place);
            if (on === hand.on || (on && hand.on && same(on, hand.on))) continue;
            if (hand.on) lift(hand.on);
            hand.on = on;
            if (on) land(on, place, velocityOf(event, on));
        }
        hand.at = at;
    };
    const up = (event: PointerEvent) => {
        const hand = hands.current.get(event.pointerId);
        hands.current.delete(event.pointerId);
        if (hand?.on) now.current.lift(hand.on);
    };
    const leave = useCallback((event: PointerEvent) => { if (!hands.current.has(event.pointerId)) setNear(null); }, []);
    const keep = (event: MouseEvent) => { if (near) event.stopPropagation(); };

    return {
        near,
        on: {
            onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up, onLostPointerCapture: up, onPointerLeave: leave,
            onMouseDown: keep, onClick: keep, onDoubleClick: keep,
        },
    };
}
