/**
 * The assistant as a thing on the canvas: a pebble with a string in it, at
 * rest in the corner. A press opens it, and it listens for as long as it is
 * held. Pulled out and let go over a node, it
 * asks about that node; let go anywhere, it springs back.
 */

import { Hint } from '@openjammer/oj-ui';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useCanvasStore } from '../../store/canvasStore';
import { canvasBox } from './onScreen';
import { CALM, everyFrame, prefersStill, Spring, THROWN } from './spring';
import { Strand } from './Strand';
import { HELD_AFTER_MS } from './useHold';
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
    /** Held where it is, and let go of again. */
    onHold: (box: Box | null) => void;
    /** Let go of at a place on the screen. */
    onDrop: (at: { x: number; y: number }) => void;
    /** Pulled over a place, or null when it is home again. */
    onPull: (at: { x: number; y: number } | null) => void;
}

export function AskPebble({ open, keys, onPress, onHold, onDrop, onPull }: AskPebbleProps) {
    const button = useRef<HTMLButtonElement>(null);
    const canvas = canvasBox(useCanvasStore((state) => state.canvasRect));
    const home = { x: canvas.x + FROM_EDGE, y: canvas.y + canvas.height - SIZE - FROM_EDGE };
    const [pull] = useState(() => ({ x: new Spring(0), y: new Spring(0) }));
    const stop = useRef<(() => void) | null>(null);
    const held = useRef<{ x: number; y: number; as: 'press' | 'pull' | 'hold'; timer: ReturnType<typeof setTimeout> } | null>(null);
    const notAPress = useRef(false);
    const [plucked, setPlucked] = useState(0);
    const box = { x: home.x, y: home.y, width: SIZE, height: SIZE };
    useEffect(
        () => () => {
            stop.current?.();
            clearTimeout(held.current?.timer);
        },
        [],
    );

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
        const now = { x: event.clientX, y: event.clientY, as: 'press' as 'press' | 'pull' | 'hold', timer: setTimeout(() => {
            now.as = 'hold';
            onHold(box);
        }, HELD_AFTER_MS) };
        held.current = now;
        setPlucked((n) => n + 1);
    };
    const onPointerMove = (event: PointerEvent) => {
        const from = held.current;
        if (!from || from.as === 'hold') return;
        const x = event.clientX - from.x;
        const y = event.clientY - from.y;
        if (from.as === 'press' && Math.hypot(x, y) < PULL) return;
        from.as = 'pull';
        clearTimeout(from.timer);
        send(x, y, { pull: 1400, drag: 62 });
        onPull({ x: event.clientX, y: event.clientY });
    };
    const letGo = (event: PointerEvent, dropped: boolean) => {
        const from = held.current;
        held.current = null;
        clearTimeout(from?.timer);
        if (!from || from.as === 'press') return;
        // The browser calls the end of a pull, and of a hold, a click too.
        notAPress.current = true;
        setTimeout(() => (notAPress.current = false), 0);
        if (from.as === 'hold') return onHold(null);
        onPull(null);
        if (dropped) onDrop({ x: event.clientX, y: event.clientY });
        send(0, 0, THROWN);
        setPlucked((n) => n + 1);
    };

    return (
        <Hint hint="Ask" explain="Press to type, hold to talk. Pull it onto a node to ask about that one." keys={keys}>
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
            onContextMenu={(event) => event.preventDefault()}
            onClick={() => !notAPress.current && onPress(box)}
        >
            <Strand mood="still" pluck={plucked} width={26} height={22} />
        </button>
        </Hint>
    );
}
