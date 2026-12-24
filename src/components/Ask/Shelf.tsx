/**
 * What can be added, each as a small picture of itself, at the place the person
 * points at. A press adds it there. Pulled off, it comes along in the hand and
 * is put down where that lets go: on the canvas, or into a cable, which lights
 * up under it.
 */

import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useCoreRuntime } from '../../core/coreRuntime';
import { Spring } from '../../motion/spring';
import { goesOnAWire } from '../../core/kindActions';
import type { Position } from '../../engine/types';
import { useCanvasStore } from '../../store/canvasStore';
import type { Action } from '../../store/commandRegistry';
import { useGraphStore } from '../../store/graphStore';
import { KindToy } from '../Nodes/drawn/KindToy';
import { nameOf, type Fitting } from './commands';

/** Further than this and it is pulled, not pressed. */
const PULLED = 6;
/** Where the hand has the card it pulled: by its title. In the card's own pixels. */
const GRIP = { x: 120, y: 20 };

export const SHELF_COLUMNS = 5;

const kindOf = (action: Action) => (action.kind ? useCoreRuntime.getState().binding?.session.kinds.get(action.kind) : undefined);

/** The picture of what a command adds. */
export function Picture({ action, lively }: { action: Action; lively: boolean }) {
    const kind = useCoreRuntime((state) => (action.kind ? state.binding?.session.kinds.get(action.kind) : undefined));
    return <KindToy kind={kind} lively={lively} />;
}

/** How far off a cable the hand may be, up or down: the card in it hides the cable. */
const NEAR = 24;
/** Finer than the band a cable is pressed on, also with the canvas drawn small. */
const FINE = 4;

/** The sound cable at a place on the screen, the nearest one. */
function cableAt({ x, y }: Position): string | undefined {
    for (let off = 0; off <= NEAR; off += FINE) {
        for (const beside of off ? [y - off, y + off] : [y]) {
            const wire = document.elementFromPoint(x, beside)?.closest('.oj-cable-group')?.querySelector<SVGElement>('[data-wire]')?.dataset.wire;
            if (wire && useGraphStore.getState().connections.get(wire)?.type === 'audio') return wire;
        }
    }
    return undefined;
}

export function Shelf({ id, things, chosen, onPoint, onPick, onPulled }: {
    id: string;
    things: readonly Fitting[];
    chosen: number;
    onPoint: (index: number) => void;
    onPick: (thing: Fitting) => void;
    /** It was put down with its corner `at` this place of the canvas; without one it was let go on the shelf again. */
    onPulled: (thing: Fitting, at: Position) => void;
}) {
    const press = useRef<{ pointer: number; index: number; from: Position } | null>(null);
    const [hand, setHand] = useState<{ thing: Fitting; at: Position; wire?: string } | null>(null);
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
            if (index !== chosen) onPoint(index);
            return;
        }
        if (held.pointer !== event.pointerId || (!pulled.current && Math.hypot(at.x - held.from.x, at.y - held.from.y) < PULLED)) return;
        pulled.current = true;
        const thing = things[held.index]!;
        // The cable it would go into is chosen, which is where it is added to.
        const kind = kindOf(thing.action);
        const wire = kind && goesOnAWire(kind) ? cableAt(at) : undefined;
        setHand({ thing, at, wire });
        const { selectedConnectionIds } = useGraphStore.getState();
        if (selectedConnectionIds.size > 1 || [...selectedConnectionIds][0] !== wire) useGraphStore.setState({ selectedConnectionIds: new Set(wire ? [wire] : []) });
    };
    const up = (event: PointerEvent<HTMLElement>) => {
        const held = press.current;
        press.current = null;
        // Not from what is drawn: a quick release comes before the last move is.
        if (!held || !pulled.current) return;
        setHand(null);
        const put = document.elementFromPoint(event.clientX, event.clientY);
        if (event.type === 'pointercancel' || !put?.closest('[data-canvas-surface], .node-canvas')) return;
        settle(card.current);
        const { zoom, screenToCanvas } = useCanvasStore.getState();
        onPulled(things[held.index]!, screenToCanvas({ x: event.clientX - GRIP.x * zoom, y: event.clientY - GRIP.y * zoom }));
    };

    return (
        <>
            <ul id={id} className={`ask-shelf${hand ? ' is-pulled' : ''}`} role="listbox" aria-label="Commands">
                {things.map((thing, i) => (
                    <li
                        key={thing.action.id}
                        id={`${id}-${i}`}
                        role="option"
                        aria-selected={i === chosen}
                        ref={i === chosen ? (tile) => tile?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                        onPointerDown={(event) => down(event, i)}
                        onPointerMove={(event) => move(event, i)}
                        onPointerUp={up}
                        onPointerCancel={up}
                        onClick={() => { if (!pulled.current) onPick(thing); }}
                    >
                        <span className="ask-shelf__picture"><Picture action={thing.action} lively={i === chosen && !hand} /></span>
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

/** The card in the hand, as large as it will be on the canvas. It hangs from the hand, and swings as that moves. */
function InHand({ ref, thing, at, wire }: { ref: RefObject<HTMLDivElement | null>; thing: Fitting; at: Position; wire?: string }) {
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
            <div ref={ref} className={`ask-hand__card${wire ? ' is-in' : ''}`} style={{ transformOrigin: `${GRIP.x}px ${GRIP.y}px` }}>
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
