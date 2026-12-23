/**
 * The tools of a card, in a ring around the hand.
 *
 * Hold the right button and flick: the tool that lies that way is done as the
 * button comes up. Or press and let go: the ring stays, and any press in a
 * tool's direction does it. The card shows what would happen before it does.
 * A hand that goes on past the ring wanted to move the canvas, and does.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { dismissHint, Hint } from '@openjammer/oj-ui';
import type { Position } from '../../engine/types';
import { Spring } from '../../motion/spring';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { canvasBox } from '../Ask/onScreen';
import type { CardTool } from './cardTools';
import { aimedAt, PAST, RADIUS, turn } from './ringAim';
import './CardRing.css';

/** Half the ring, and the room kept between it and the canvas's edge. */
const REACH = 92;

const ARROWS: Readonly<Record<string, number>> = { ArrowUp: 0, ArrowRight: 90, ArrowDown: 180, ArrowLeft: 270 };

/** Where a tool says its name: away from the ring. */
const SIDES = ['top', 'right', 'bottom', 'left'];

export interface OpenRing {
    /** Counts the openings: each one is a ring of its own. */
    id: number;
    node: string;
    title: string;
    /** Where the hand is, on the screen. */
    at: Position;
    /** How it was opened: by a button still held, by a press, or by a key. */
    by: 'hold' | 'press' | 'key';
    tools: readonly CardTool[];
}

interface CardRingProps {
    ring: OpenRing;
    /** The hand went past the ring with the button held: the canvas goes with it from here. */
    onPast: (at: Position) => void;
    /** It is off the screen. */
    onGone: (id: number) => void;
}

/** Where its middle is drawn: under the hand, or as near as the whole ring fits. */
function middleFor(at: Position): Position {
    const { x, y, width, height } = canvasBox();
    const within = (value: number, from: number, size: number) => (size < 2 * REACH ? from + size / 2 : Math.max(from + REACH, Math.min(from + size - REACH, value)));
    return { x: within(at.x, x, width), y: within(at.y, y, height) };
}

export function CardRing({ ring, onPast, onGone }: CardRingProps) {
    const { id, node, title, at, by, tools } = ring;
    const root = useRef<HTMLDivElement>(null);
    const bead = useRef<HTMLSpanElement>(null);
    const held = useRef(by === 'hold');
    const left = useRef(false);
    const [opened] = useState(() => middleFor(at));
    /** Where its middle is, on the screen. Once let go it lies on the canvas, and goes where that goes. */
    const middle = useRef(opened);
    const spot = useRef<Position | null>(null);
    const returnTo = useRef<Element | null>(null);
    const [aimed, setAimed] = useState(by === 'key' ? 0 : -1);
    const [grown] = useState(() => new Spring(0, { response: 0.24, rest: 0.004 }));
    const [rolled] = useState(() => new Spring(tools[0]?.way ?? 0, { response: 0.2 }));

    /** Let go of the screen: nothing in it can be pressed any more, and it draws back into its middle. */
    const leave = useCallback(() => {
        if (left.current) return;
        left.current = true;
        held.current = false;
        dismissHint();
        if (root.current) root.current.style.pointerEvents = 'none';
        // The keys go back at once to where they were: the next one may be a note.
        const was = returnTo.current;
        if (root.current?.contains(document.activeElement)) {
            if (was instanceof HTMLElement && was !== document.body && was.isConnected) was.focus({ preventScroll: true });
            else (document.activeElement as HTMLElement).blur();
        }
        setAimed(-1);
        grown.to(0, { response: 0.16 });
    }, [grown]);

    const pick = useCallback((index: number) => {
        const tool = tools[index];
        if (left.current) return;
        leave();
        tool?.run();
    }, [leave, tools]);

    useLayoutEffect(() => {
        grown.drawnBy((value) => {
            root.current?.style.setProperty('--grown', value.toFixed(3));
            if (left.current && value <= 0) onGone(id);
        });
        rolled.drawnBy((value) => {
            if (bead.current) bead.current.style.transform = `rotate(${value}deg) translateY(-${RADIUS}px)`;
        });
        grown.to(1);
        return () => {
            grown.stop();
            rolled.stop();
        };
    }, [grown, rolled, id, onGone]);

    // The bead rolls the short way round; the first time it is simply there.
    const before = useRef(-1);
    useLayoutEffect(() => {
        const tool = tools[aimed];
        if (tool) {
            const to = rolled.value + turn(rolled.value, tool.way);
            if (before.current < 0) rolled.jump(to);
            else rolled.to(to);
        }
        before.current = aimed;
    }, [aimed, tools, rolled]);

    // The card shows what the tool under the hand would do to it.
    const showing = tools[aimed]?.id;
    useEffect(() => {
        if (!showing) return;
        const roots = [...useGraphStore.getState().selectedNodeIds].flatMap((chosen) => document.querySelector<HTMLElement>(`[data-canvas-node-root="${CSS.escape(chosen)}"]`) ?? []);
        for (const card of roots) card.dataset.wouldBe = showing;
        return () => {
            for (const card of roots) delete card.dataset.wouldBe;
        };
    }, [showing]);

    useEffect(() => {
        const ways = tools.map((tool) => tool.way);
        const lay = () => (spot.current = useCanvasStore.getState().screenToCanvas(middle.current));
        if (!held.current) lay();
        const from = (event: { clientX: number; clientY: number }) => {
            const { x, y } = held.current ? at : middle.current;
            return [event.clientX - x, event.clientY - y] as const;
        };
        const move = (event: globalThis.MouseEvent) => {
            if (left.current) return;
            const [dx, dy] = from(event);
            if (held.current && Math.hypot(dx, dy) > PAST) {
                leave();
                onPast({ x: event.clientX, y: event.clientY });
            } else setAimed(aimedAt(ways, dx, dy));
        };
        const up = (event: globalThis.MouseEvent) => {
            if (event.button !== 2 || !held.current) return;
            const index = aimedAt(ways, ...from(event));
            held.current = false;
            if (index >= 0) pick(index);
            else lay();
        };
        const down = (event: globalThis.MouseEvent) => {
            if (!root.current?.contains(event.target as Node)) leave();
        };
        // Before the canvas hears of it.
        window.addEventListener('mousemove', move, true);
        window.addEventListener('mouseup', up, true);
        window.addEventListener('mousedown', down, true);
        window.addEventListener('blur', leave);
        const canvas = useCanvasStore.subscribe(({ canvasToScreen, canvasRect }) => {
            if (!spot.current || !root.current) return;
            middle.current = canvasToScreen(spot.current);
            root.current.style.left = `${middle.current.x - canvasRect.left}px`;
            root.current.style.top = `${middle.current.y - canvasRect.top}px`;
        });
        const graph = useGraphStore.subscribe((now) => !now.nodes.has(node) && leave());
        return () => {
            window.removeEventListener('mousemove', move, true);
            window.removeEventListener('mouseup', up, true);
            window.removeEventListener('mousedown', down, true);
            window.removeEventListener('blur', leave);
            canvas();
            graph();
        };
    }, [tools, at, node, leave, pick, onPast]);

    // The arrows are its own while it is there.
    useEffect(() => {
        returnTo.current = document.activeElement;
        const first = by === 'key' ? root.current?.querySelector<HTMLElement>('button') : root.current;
        first?.focus({ preventScroll: true });
    }, [by]);

    const onKeyDown = (event: KeyboardEvent) => {
        const way = ARROWS[event.key];
        if (event.key === 'Escape') leave();
        else if (way !== undefined) {
            const buttons = root.current?.querySelectorAll('button');
            const index = aimedAt(tools.map((tool) => tool.way), Math.sin((way * Math.PI) / 180) * RADIUS, -Math.cos((way * Math.PI) / 180) * RADIUS);
            if (index >= 0) buttons?.[index]?.focus();
        } else return;
        event.preventDefault();
        event.stopPropagation();
    };

    const canvas = useCanvasStore.getState().canvasRect;
    const quiet = (event: MouseEvent) => event.stopPropagation();
    return (
        <div
            ref={root}
            className="card-ring"
            role="menu"
            aria-label={title}
            tabIndex={-1}
            data-aimed={aimed >= 0 ? tools[aimed]!.id : undefined}
            style={{ left: opened.x - canvas.left, top: opened.y - canvas.top }}
            onKeyDown={onKeyDown}
            // Under the canvas's own hand it would begin a selection there.
            onMouseDown={quiet}
            onMouseUp={quiet}
            onClick={(event) => {
                event.stopPropagation();
                const index = aimedAt(tools.map((tool) => tool.way), event.clientX - middle.current.x, event.clientY - middle.current.y);
                if (index >= 0) pick(index);
                else leave();
            }}
        >
            <span ref={bead} className="card-ring__bead" aria-hidden="true" />
            {tools.map((tool, index) => (
                <Hint key={tool.id} {...tool.hint}>
                    <button
                        type="button"
                        role="menuitem"
                        className="card-ring__tool"
                        aria-label={tool.hint.hint}
                        data-hint-side={SIDES[Math.round(tool.way / 90) % 4]}
                        style={{ '--way': `${tool.way}deg` } as CSSProperties}
                        onFocus={() => setAimed(index)}
                        onClick={(event) => {
                            event.stopPropagation();
                            pick(index);
                        }}
                    >
                        {tool.icon}
                    </button>
                </Hint>
            ))}
        </div>
    );
}
