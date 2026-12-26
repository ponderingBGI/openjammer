/**
 * What can be added, each as a small picture of itself, at the place the person
 * points at. A press adds it there. Pulled off, it comes along in the hand and
 * is put down where that lets go: on the canvas, into a cable, or on the
 * timeline (`goal.ts`). What it goes on lights up under it.
 */

import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useCoreRuntime } from '../../core/coreRuntime';
import { Spring } from '../../motion/spring';
import type { Position } from '../../engine/types';
import { useCanvasStore } from '../../store/canvasStore';
import type { Action, ActionCtx } from '../../store/commandRegistry';
import { KindToy } from '../Nodes/drawn/KindToy';
import { nameOf, type Fitting } from './commands';
import { choose, goalAt, useTrackAwaited, type Goal } from './goal';

/** Further than this and it is pulled, not pressed. */
const PULLED = 6;
/** Where the hand has the card it pulled: by its title. In the card's own pixels. */
const GRIP = { x: 120, y: 20 };

export const SHELF_COLUMNS = 5;

/** The picture of what a command adds. */
export function Picture({ action, lively }: { action: Action; lively: boolean }) {
    const kind = useCoreRuntime((state) => (action.kind ? state.binding?.session.kinds.get(action.kind) : undefined));
    return <KindToy kind={kind} lively={lively} />;
}

export function Shelf({ id, name, start = 0, room, things, chosen, onPoint, onPick, onPulled }: {
    id: string;
    /** What this part of a longer list is called, and how many stand before it. */
    name?: string;
    start?: number;
    /** How tall it is at most, where it is the whole list. */
    room?: number;
    things: readonly Fitting[];
    chosen: number;
    onPoint: (index: number) => void;
    onPick: (thing: Fitting) => void;
    /** It was put down: there on the canvas, or on what is chosen on the timeline. */
    onPulled: (thing: Fitting, there: Partial<ActionCtx>) => void;
}) {
    const press = useRef<{ pointer: number; index: number; from: Position } | null>(null);
    const [hand, setHand] = useState<{ thing: Fitting; at: Position; goal?: Goal } | null>(null);
    const goal = useRef<Goal>(undefined);
    const card = useRef<HTMLDivElement>(null);
    /** A pull ends in a click too. */
    const pulled = useRef(false);

    const down = (event: PointerEvent<HTMLElement>, index: number) => {
        pulled.current = false;
        if (event.button !== 0) return;
        press.current = { pointer: event.pointerId, index, from: { x: event.clientX, y: event.clientY } };
        event.currentTarget.setPointerCapture?.(event.pointerId);
    };
    const move = (event: PointerEvent<HTMLElement>, index: number) => {
        const [held, at] = [press.current, { x: event.clientX, y: event.clientY }];
        if (!held) {
            if (start + index !== chosen) onPoint(start + index);
            return;
        }
        if (held.pointer !== event.pointerId || (!pulled.current && Math.hypot(at.x - held.from.x, at.y - held.from.y) < PULLED)) return;
        pulled.current = true;
        const thing = things[held.index]!;
        setHand({ thing, at, goal: aim(at, thing) });
    };
    const aim = (at: Position | null, thing: Fitting): Goal | undefined => {
        const next = at ? goalAt(at, thing.action) : undefined;
        choose(next, goal.current);
        goal.current = next;
        return next;
    };
    const up = (event: PointerEvent<HTMLElement>) => {
        const held = press.current;
        press.current = null;
        // Not from what is drawn: a quick release comes before the last move is.
        if (!held || !pulled.current) return;
        setHand(null);
        const thing = things[held.index]!;
        const put = aim(event.type === 'pointercancel' ? null : { x: event.clientX, y: event.clientY }, thing);
        goal.current = undefined;
        useTrackAwaited.setState({ awaited: false });
        if (!put) return;
        settle(card.current);
        const { zoom, screenToCanvas } = useCanvasStore.getState();
        if (put.on === 'canvas' || put.on === 'wire') onPulled(thing, { point: screenToCanvas({ x: event.clientX - GRIP.x * zoom, y: event.clientY - GRIP.y * zoom }) });
        // Not about the card the shelf was opened on any more.
        else onPulled(thing, { point: undefined, node: undefined, selectedIds: [], ownTrack: put.on === 'track' });
    };

    return (
        <>
            <ul id={name === undefined ? id : undefined} className={`ask-shelf${hand ? ' is-pulled' : ''}`} role={name === undefined ? 'listbox' : 'group'} aria-label={name ?? 'Commands'} style={{ maxHeight: room }}>
                {things.map((thing, i) => (
                    <li
                        key={thing.action.id}
                        id={`${id}-${start + i}`}
                        role="option"
                        aria-selected={start + i === chosen}
                        ref={start + i === chosen ? (tile) => tile?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                        onPointerDown={(event) => down(event, i)}
                        onPointerMove={(event) => move(event, i)}
                        onPointerUp={up}
                        onPointerCancel={up}
                        onClick={() => { if (!pulled.current) onPick(thing); }}
                    >
                        <span className="ask-shelf__picture"><Picture action={thing.action} lively={start + i === chosen && !hand} /></span>
                        <span className="ask-shelf__name">{nameOf(thing.action)}</span>
                    </li>
                ))}
            </ul>
            {hand && createPortal(<InHand ref={card} {...hand} />, document.body)}
        </>
    );
}

/** How far the card swings for each pixel the hand goes sideways, and at most, in degrees. */
const SWINGS = 0.35;
const MOST = 9;

/** The card in the hand, as large as it will be on the canvas, and small over the timeline. It hangs from the hand, and swings as that moves. */
function InHand({ ref, thing, at, goal }: { ref: RefObject<HTMLDivElement | null>; thing: Fitting; at: Position; goal?: Goal }) {
    const zoom = useCanvasStore((state) => state.zoom);
    const [swing] = useState(() => new Spring(0, { response: 0.45, damping: 0.4, rest: 0.05 }));
    const last = useRef(at.x);
    useEffect(() => {
        swing.drawnBy((angle) => ref.current?.style.setProperty('rotate', `${angle.toFixed(2)}deg`));
        return () => swing.stop();
    }, [swing, ref]);
    useEffect(() => {
        const by = at.x - last.current;
        last.current = at.x;
        swing.to(Math.max(-MOST, Math.min(MOST, -by * SWINGS)));
        // The hand holds still: it hangs straight again.
        const still = setTimeout(() => swing.to(0), 40);
        return () => clearTimeout(still);
    }, [at.x, swing]);
    return (
        <div className="ask-hand" aria-hidden="true" style={{ transform: `translate(${at.x - GRIP.x * zoom}px, ${at.y - GRIP.y * zoom}px) scale(${zoom})` }}>
            <div ref={ref} className={`ask-hand__card${goal?.on === 'wire' ? ' is-in' : goal && goal.on !== 'canvas' ? ' is-small' : ''}`} style={{ transformOrigin: `${GRIP.x}px ${GRIP.y}px` }}>
                <div className="ask-hand__name">{nameOf(thing.action)}</div>
                <div className="ask-hand__picture"><Picture action={thing.action} lively /></div>
            </div>
        </div>
    );
}

/** What was put down stays until the card itself is there. */
function settle(card: HTMLElement | null): void {
    const hand = card?.parentElement;
    if (!hand) return;
    const left = hand.cloneNode(true) as HTMLElement;
    document.body.append(left);
    const fade = left.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 180, delay: 120, fill: 'forwards' });
    if (fade) fade.onfinish = () => left.remove();
    else left.remove();
}
