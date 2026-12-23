/**
 * A box that changes shape where it is: it grows out of the box it came from
 * to fit what is in it, and follows whenever that changes. Place and size are
 * springs, so it can be sent elsewhere halfway.
 */

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { CALM, everyFrame, prefersStill, Spring } from './spring';

export interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface Morph {
    /** On the box itself: it must be `position: absolute` at 0, 0. */
    box: RefObject<HTMLDivElement | null>;
    /** On what is in it, which has the size it wants. */
    inside: RefObject<HTMLDivElement | null>;
    /** Where the box is drawn now. */
    now: () => Box;
}

const KEYS = ['x', 'y', 'width', 'height'] as const;

/**
 * `place` says where the box should be for the size its content has. `from` is
 * where it starts, read once.
 */
export function useMorph(place: (size: { width: number; height: number }) => { x: number; y: number }, from: Box): Morph {
    const box = useRef<HTMLDivElement>(null);
    const inside = useRef<HTMLDivElement>(null);
    const [springs] = useState(() => ({ x: new Spring(from.x), y: new Spring(from.y), width: new Spring(from.width), height: new Spring(from.height) }));
    const stop = useRef<(() => void) | null>(null);
    const wanted = useRef(place);

    const draw = useCallback(() => {
        const style = box.current?.style;
        if (!style) return;
        style.transform = `translate3d(${springs.x.value}px, ${springs.y.value}px, 0)`;
        style.width = `${Math.max(0, springs.width.value)}px`;
        style.height = `${Math.max(0, springs.height.value)}px`;
    }, [springs]);

    const go = useCallback(() => {
        const content = inside.current;
        if (!content) return;
        const size = { width: content.offsetWidth, height: content.offsetHeight };
        const goal: Box = { ...wanted.current(size), ...size };
        for (const key of KEYS) {
            springs[key].goal = goal[key];
            springs[key].feel = CALM;
            if (prefersStill()) springs[key].rest();
        }
        draw();
        stop.current ??= everyFrame((seconds) => {
            const rested = KEYS.map((key) => springs[key].step(seconds)).every(Boolean);
            draw();
            if (rested) stop.current = null;
            return rested;
        });
    }, [springs, draw]);

    useLayoutEffect(() => {
        wanted.current = place;
        go();
    });

    useLayoutEffect(() => {
        const content = inside.current;
        if (!content || typeof ResizeObserver === 'undefined') return;
        const watch = new ResizeObserver(go);
        watch.observe(content);
        return () => {
            watch.disconnect();
            stop.current?.();
            stop.current = null;
        };
    }, [go]);

    const now = useCallback(() => ({ x: springs.x.value, y: springs.y.value, width: springs.width.value, height: springs.height.value }), [springs]);
    return { box, inside, now };
}
