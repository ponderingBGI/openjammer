/**
 * The tools of a thing, in a ring around the hand: of a card, a clip, a note.
 *
 * Hold the right button and flick: the tool that lies that way is done as the
 * button comes up. Or press and let go: the ring stays, and any press in a
 * tool's direction does it. The thing shows what would happen before it does.
 * A hand that goes on past the ring wanted to move the view, and does.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { dismissHint, Hint, type HintEntry } from '@openjammer/oj-ui';
import type { Position } from '../../engine/types';
import { Spring } from '../../motion/spring';
import type { Box } from '../Ask/useMorph';
import { aimedAt, PAST, RADIUS, turn } from './ringAim';
import './ToolRing.css';

/** Half the ring, and the room kept between it and the edge of the view. */
const REACH = 92;

const ARROWS: Readonly<Record<string, number>> = { ArrowUp: 0, ArrowRight: 90, ArrowDown: 180, ArrowLeft: 270 };

/** Where a tool says its name: away from the ring. */
const SIDES = ['top', 'right', 'bottom', 'left'];

export interface RingTool {
    id: string;
    /** Degrees from straight up, clockwise. */
    way: number;
    icon: ReactNode;
    hint: HintEntry;
    run: () => void;
    /** Show on the things themselves what it would do, until the answer is called (`wouldBe.ts`). */
    show?: () => () => void;
}

/** What the ring lies on once it is let go. */
export interface RingGround {
    /** The part of the screen the whole ring keeps to. */
    room: () => Box;
    /** Say where this place of the screen goes to when the view moves, and `null` when what the ring is about is gone. */
    follow: (at: Position, moved: (to: Position | null) => void) => () => void;
}

export interface OpenRing {
    /** Counts the openings: each one is a ring of its own. */
    id: number;
    title: string;
    /** Where the hand is, on the screen. */
    at: Position;
    /** How it was opened: by a button still held, by a press, or by a key. */
    by: 'hold' | 'press' | 'key';
    tools: readonly RingTool[];
    ground: RingGround;
}

interface ToolRingProps {
    ring: OpenRing;
    /** The hand went past the ring with the button held: the view goes with it from here. */
    onPast: (at: Position) => void;
    /** It is off the screen. */
    onGone: (id: number) => void;
}

/** Where its middle is drawn: under the hand, or as near as the whole ring fits. */
function middleFor(at: Position, { x, y, width, height }: Box): Position {
    const within = (value: number, from: number, size: number) => (size < 2 * REACH ? from + size / 2 : Math.max(from + REACH, Math.min(from + size - REACH, value)));
    return { x: within(at.x, x, width), y: within(at.y, y, height) };
}

export function ToolRing({ ring, onPast, onGone }: ToolRingProps) {
    const { id, title, at, by, tools, ground } = ring;
    const root = useRef<HTMLDivElement>(null);
    const bead = useRef<HTMLSpanElement>(null);
    const held = useRef(by === 'hold');
    const left = useRef(false);
    const [opened] = useState(() => middleFor(at, ground.room()));
    /** Where its middle is, on the screen. Once let go it lies on the ground, and goes where that goes. */
    const middle = useRef(opened);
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

    // What the tool under the hand would do is there to be seen.
    const show = tools[aimed]?.show;
    useEffect(() => show?.(), [show]);

    useEffect(() => {
        const ways = tools.map((tool) => tool.way);
        let stop: (() => void) | undefined;
        const lay = () => {
            stop?.();
            stop = ground.follow(middle.current, (to) => {
                if (!to) return leave();
                // Under a held button it stays where the hand began.
                if (held.current || !root.current) return;
                middle.current = to;
                root.current.style.left = `${to.x}px`;
                root.current.style.top = `${to.y}px`;
            });
        };
        lay();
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
        // Before the view hears of it.
        window.addEventListener('mousemove', move, true);
        window.addEventListener('mouseup', up, true);
        window.addEventListener('mousedown', down, true);
        window.addEventListener('blur', leave);
        return () => {
            window.removeEventListener('mousemove', move, true);
            window.removeEventListener('mouseup', up, true);
            window.removeEventListener('mousedown', down, true);
            window.removeEventListener('blur', leave);
            stop?.();
        };
    }, [tools, at, ground, leave, pick, onPast]);

    // The arrows are its own while it is there.
    useEffect(() => {
        if (!root.current?.contains(document.activeElement)) returnTo.current = document.activeElement;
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

    const quiet = (event: MouseEvent) => event.stopPropagation();
    return createPortal(
        <div
            ref={root}
            className="tool-ring"
            role="menu"
            aria-label={title}
            tabIndex={-1}
            data-aimed={aimed >= 0 ? tools[aimed]!.id : undefined}
            style={{ left: opened.x, top: opened.y }}
            onKeyDown={onKeyDown}
            // What it was opened from has hands of its own, and would take these too.
            onPointerDown={quiet}
            onMouseDown={quiet}
            onMouseUp={quiet}
            onDoubleClick={quiet}
            onContextMenu={(event) => { event.preventDefault(); quiet(event); }}
            onClick={(event) => {
                event.stopPropagation();
                const index = aimedAt(tools.map((tool) => tool.way), event.clientX - middle.current.x, event.clientY - middle.current.y);
                if (index >= 0) pick(index);
                else leave();
            }}
        >
            <span ref={bead} className="tool-ring__bead" aria-hidden="true" />
            {tools.map((tool, index) => (
                <Hint key={tool.id} {...tool.hint}>
                    <button
                        type="button"
                        role="menuitem"
                        className="tool-ring__tool"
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
        </div>,
        document.body,
    );
}
