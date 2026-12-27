/**
 * The assistant as a thing on the canvas: a pebble with a string in it, at
 * rest in the corner. A press opens it to type, and held it begins to talk with
 * them. Pulled out and let go over a node, it
 * asks about that node; let go anywhere, it springs back. Under the pointer it
 * opens a little and says one thing somebody could ask, another each time.
 */

import { Hint } from '@openjammer/oj-ui';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useCanvasStore } from '../../store/canvasStore';
import { heldWasJoined } from '../../midi/deviceStore';
import { Spring } from '../../motion/spring';
import { pebbleBox, wholeCanvas } from './onScreen';
import { Strand } from './Strand';
import { whenHeld } from './useHold';
import type { Box } from './useMorph';

/** How far a press moves before it is a pull. */
const PULL = 6;
/** In the hand it is close behind; let go, it swings past its place and comes back. */
const IN_HAND = { response: 0.17, damping: 0.83 };
const THROWN = { response: 0.39, damping: 0.53 };

/** What it says somebody could ask. */
const SAYS = ['make a slow beat', 'a warm bass', 'a sad chord loop', 'record what I play', 'let me hear myself sing'];

interface AskPebbleProps {
    /** Hidden while the field or the conversation that grew out of it is open. */
    open: boolean;
    /** What was asked stands beside its string, in one box with it: that box is drawn there. */
    joined?: boolean;
    /** The key that does the same, and the pad that begins to talk. */
    keys?: string;
    pad?: string;
    /** The pointer came to it: somebody may be about to talk. */
    onNear: () => void;
    onPress: (box: Box) => void;
    /** Held where it is. */
    onHold: () => void;
    /** It was held only for a pad to be put on it. */
    onTaught: () => void;
    /** Let go of at a place on the screen. */
    onDrop: (at: { x: number; y: number }) => void;
    /** Pulled over a place, or null when it is home again. */
    onPull: (at: { x: number; y: number } | null) => void;
}

export function AskPebble({ open, joined = false, keys, pad, onNear, onPress, onHold, onTaught, onDrop, onPull }: AskPebbleProps) {
    const button = useRef<HTMLButtonElement>(null);
    const rest = pebbleBox(wholeCanvas(useCanvasStore((state) => state.canvasRect)));
    const [pull] = useState(() => ({ x: new Spring(0), y: new Spring(0) }));
    const held = useRef<{ x: number; y: number; as: 'press' | 'pull' | 'hold'; leave: () => void } | null>(null);
    const notAPress = useRef(false);
    const [plucked, setPlucked] = useState(0);
    const [says, setSays] = useState(-1);
    const [pulled, setPulled] = useState(false);
    useEffect(() => {
        const draw = () => {
            const speed = Math.min(0.22, Math.hypot(pull.x.velocity, pull.y.velocity) / 9000);
            const turn = Math.atan2(pull.y.velocity, pull.x.velocity);
            // It gives a little the way it flies, as something soft does.
            if (button.current) button.current.style.transform = `translate3d(${pull.x.value}px, ${pull.y.value}px, 0) rotate(${turn}rad) scale(${1 + speed}, ${1 - speed}) rotate(${-turn}rad)`;
        };
        pull.x.drawnBy(draw);
        pull.y.drawnBy(draw);
        return () => {
            pull.x.stop();
            pull.y.stop();
            held.current?.leave();
        };
    }, [pull]);

    const send = (x: number, y: number, feel: typeof THROWN) => {
        pull.x.to(x, feel);
        pull.y.to(y, feel);
    };
    /** Where it is on the screen: it rides on the dock. */
    const here = (): Box => {
        const { x, y, width, height } = button.current!.getBoundingClientRect();
        return { x, y, width, height };
    };

    const onPointerDown = (event: PointerEvent) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const now = { x: event.clientX, y: event.clientY, as: 'press' as 'press' | 'pull' | 'hold', leave: whenHeld(() => {
            now.as = 'hold';
            onHold();
        }) };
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
        setPulled(true);
        from.leave();
        send(x, y, IN_HAND);
        onPull({ x: event.clientX, y: event.clientY });
    };
    const letGo = (event: PointerEvent, dropped: boolean) => {
        const from = held.current;
        held.current = null;
        from?.leave();
        if (!from || from.as === 'press') return;
        // The browser calls the end of a pull, and of a hold, a click too.
        notAPress.current = true;
        setTimeout(() => (notAPress.current = false), 0);
        if (from.as === 'hold') return heldWasJoined() ? onTaught() : undefined;
        onPull(null);
        setPulled(false);
        if (dropped) onDrop({ x: event.clientX, y: event.clientY });
        send(0, 0, THROWN);
        setPlucked((n) => n + 1);
    };

    return (
        <Hint hint="Ask" explain={`Press to type, hold to talk${pad ? `, or press ${pad}` : ''}. Pull it onto a node to ask about that one. Held while you hit a pad, that pad starts the talk from then on, and mutes you when you hit it again.`} keys={keys}>
        <button
            ref={button}
            type="button"
            className="ask-pebble"
            data-open={open}
            data-joined={joined}
            data-pulled={pulled}
            data-press="talk"
            aria-label="Ask"
            style={{ left: rest.x, top: rest.y }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(event) => letGo(event, true)}
            onPointerCancel={(event) => letGo(event, false)}
            onPointerEnter={() => {
                onNear();
                setPlucked((n) => n + 1);
                setSays((n) => (n + 1) % SAYS.length);
            }}
            onContextMenu={(event) => event.preventDefault()}
            onClick={() => !notAPress.current && onPress(here())}
        >
            <span className="ask-pebble__string"><Strand mood="still" pluck={plucked} width={26} height={22} /></span>
            <span className="ask-pebble__says" aria-hidden="true"><span>{SAYS[says]}</span></span>
        </button>
        </Hint>
    );
}
