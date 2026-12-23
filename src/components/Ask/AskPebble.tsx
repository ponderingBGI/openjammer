/**
 * The assistant as a thing on the canvas: a pebble with a string in it, at
 * rest in the corner. A press opens it. Pulled out and let go over a node, it
 * asks about that node; let go anywhere, it springs back.
 */

import { Hint } from '@openjammer/oj-ui';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useCanvasStore } from '../../store/canvasStore';
import { canvasBox } from './onScreen';
import { CALM, everyFrame, prefersStill, Spring, THROWN } from './spring';
import { Strand } from './Strand';
import type { Box } from './useMorph';

const SIZE = 46;
const FROM_EDGE = 20;
/** How far a press moves before it is a pull. */
const PULL = 6;

interface AskPebbleProps {
    /** Hidden while the field that grew out of it is open. */
    open: boolean;
    /** The key that does the same. */
    keys?: string;
    onPress: (box: Box) => void;
    /** Let go of at a place on the screen. */
    onDrop: (at: { x: number; y: number }) => void;
    /** Pulled over a place, or null when it is home again. */
    onPull: (at: { x: number; y: number } | null) => void;
}

export function AskPebble({ open, keys, onPress, onDrop, onPull }: AskPebbleProps) {
    const button = useRef<HTMLButtonElement>(null);
    const canvas = canvasBox(useCanvasStore((state) => state.canvasRect));
    const home = { x: canvas.x + FROM_EDGE, y: canvas.y + canvas.height - SIZE - FROM_EDGE };
    const [pull] = useState(() => ({ x: new Spring(0), y: new Spring(0) }));
    const stop = useRef<(() => void) | null>(null);
    const held = useRef<{ x: number; y: number; pulled: boolean } | null>(null);
    const justPulled = useRef(false);
    const [plucked, setPlucked] = useState(0);
    useEffect(() => () => stop.current?.(), []);

    const move = () => {
        stop.current ??= everyFrame((seconds) => {
            const rested = [pull.x.step(seconds), pull.y.step(seconds)].every(Boolean);
            const speed = Math.min(0.22, Math.hypot(pull.x.speed, pull.y.speed) / 9000);
            const turn = Math.atan2(pull.y.speed, pull.x.speed);
            // It gives a little the way it flies, as something soft does.
            if (button.current) button.current.style.transform = `translate3d(${pull.x.value}px, ${pull.y.value}px, 0) rotate(${turn}rad) scale(${1 + speed}, ${1 - speed}) rotate(${-turn}rad)`;
            if (rested) stop.current = null;
            return rested;
        });
    };
    const send = (x: number, y: number, feel: typeof CALM) => {
        for (const [spring, goal] of [[pull.x, x], [pull.y, y]] as const) {
            spring.goal = goal;
            spring.feel = feel;
            if (prefersStill()) spring.rest();
        }
        move();
    };

    const onPointerDown = (event: PointerEvent) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        held.current = { x: event.clientX, y: event.clientY, pulled: false };
        setPlucked((n) => n + 1);
    };
    const onPointerMove = (event: PointerEvent) => {
        const from = held.current;
        if (!from) return;
        const x = event.clientX - from.x;
        const y = event.clientY - from.y;
        if (!from.pulled && Math.hypot(x, y) < PULL) return;
        from.pulled = true;
        send(x, y, { pull: 1400, drag: 62 });
        onPull({ x: event.clientX, y: event.clientY });
    };
    const letGo = (event: PointerEvent, dropped: boolean) => {
        const from = held.current;
        held.current = null;
        if (!from?.pulled) return;
        onPull(null);
        if (dropped) onDrop({ x: event.clientX, y: event.clientY });
        send(0, 0, THROWN);
        setPlucked((n) => n + 1);
        // The browser calls the end of a pull a click too.
        justPulled.current = true;
        setTimeout(() => (justPulled.current = false), 0);
    };

    return (
        <Hint hint="Ask" explain="Say what you want, and it happens on the canvas. Pull it onto a node to ask about that one." keys={keys}>
        <button
            ref={button}
            type="button"
            className="ask-pebble"
            data-open={open}
            aria-label="Ask"
            style={{ left: home.x, top: home.y, width: SIZE, height: SIZE }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(event) => letGo(event, true)}
            onPointerCancel={(event) => letGo(event, false)}
            onPointerEnter={() => setPlucked((n) => n + 1)}
            onClick={() => !justPulled.current && onPress({ x: home.x, y: home.y, width: SIZE, height: SIZE })}
        >
            <Strand mood="still" pluck={plucked} width={26} height={22} />
        </button>
        </Hint>
    );
}
