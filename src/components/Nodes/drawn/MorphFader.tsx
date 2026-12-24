/**
 * The face of `ctl.morph`: one wide fader, and behind it a line for each dial
 * it turns, from how far that is turned with the fader on the left to how far
 * with it on the right. The plus at either end goes there and listens: every
 * dial that is turned on the canvas then joins, and keeps that for this end
 * (`core/morph.ts`). The handle stands where the engine says the fader is, on
 * its way to where the hand put it.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { Hint } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../../engine/types';
import { resolveNodeDefinition } from '../../../engine/registry';
import { scopeOf, splitStoreId } from '../../../core/coreGroups';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { joinedTo, type End } from '../../../core/morph';
import { listenWith, useListening } from '../../../core/morphStore';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { portWords } from '../../../core/portWords';
import { splitRef } from '../../../core/protocol';
import { useCoreValue } from '../../../core/useCoreValue';
import { HINTS } from '../../../hints';
import { holdDial } from '../../../midi/deviceStore';
import { useGraphStore } from '../../../store/graphStore';
import { useGestureBracket } from '../nodeControls';
import { useSocket } from '../sockets';
import { useDialled } from '../useDialled';
import { useSongValue } from '../useSongValue';
import { clamp } from './drawing';
import './MorphFader.css';

const WIDTH = 208;
const HEIGHT = 104;
const HANDLE = 12;
/** The way of the handle's middle, and how much of the height a line may use. */
const [FROM, TO] = [HANDLE / 2, WIDTH - HANDLE / 2];
const EDGE = 8;
/** How near a line a hand reads it. */
const NEAR = 8;
/** How near an end a hand is at it. */
const SNAP = 0.03;

const xOf = (at: number) => FROM + at * (TO - FROM);
const yOf = (high: number) => HEIGHT - EDGE - high * (HEIGHT - 2 * EDGE);

export function MorphFader({ node }: { node: GraphNode }) {
    const data = node.data as Record<string, unknown>;
    const from = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const at = useDialled(node.id, 'at', from.at, Number(data.at ?? 0));
    const now = Number(useCoreValue(`${node.id}.now`) ?? at.value);
    const inSong = useSongValue(`${node.id}.at`) !== undefined;
    const socket = useSocket('at');
    const lines = useJoined(node);
    const listening = useListening((state) => (state.listening?.node === node.id ? state.listening.end : null));

    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const { begin, end } = useGestureBracket();
    const svgRef = useRef<SVGSVGElement>(null);
    const hold = useRef<{ pointer: number; lift: number } | null>(null);
    const [inHand, setInHand] = useState(false);
    const [near, setNear] = useState<number | null>(null);

    // A card that goes takes its ear along.
    useEffect(() => () => {
        if (useListening.getState().listening?.node === node.id && !useGraphStore.getState().nodes.has(node.id)) listenWith(null);
    }, [node.id]);

    const go = (to: number) => {
        const next = Number(to.toFixed(3));
        if (at.driven || next === at.value) return;
        if (at.turn) return at.turn(next);
        begin();
        updateNodeData<NodeData>(node.id, { at: next });
    };
    /** Who moves the fader is done with the end it stood at. */
    const slide = (to: number) => {
        if (listening) listenWith(null);
        go(clamp(to, 0, 1));
    };
    const listen = (which: End) => {
        if (listening === which) return listenWith(null);
        go(which === 'a' ? 0 : 1);
        end();
        listenWith({ node: node.id, end: which });
    };

    /** The hand, in the drawing's units. */
    const place = (event: PointerEvent): [number, number] => {
        const box = svgRef.current!.getBoundingClientRect();
        return [((event.clientX - box.left) / (box.width || WIDTH)) * WIDTH, ((event.clientY - box.top) / (box.height || HEIGHT)) * HEIGHT];
    };
    const along = (x: number) => (x - FROM) / (TO - FROM);
    /** A hand near an end is at it. The keys go as far as they say. */
    const drag = (x: number) => { const to = along(x); slide(to < SNAP ? 0 : to > 1 - SNAP ? 1 : to); };
    const lineAt = ([x, y]: [number, number]): number | null => {
        const far = lines.map((line) => Math.abs(yOf(line.a + (line.b - line.a) * clamp(along(x), 0, 1)) - y));
        const nearest = Math.min(...far);
        return nearest <= NEAR ? lines[far.indexOf(nearest)]!.place : null;
    };
    const down = (event: PointerEvent<SVGSVGElement>) => {
        if (event.button !== 0 || hold.current) return;
        // The press is the fader's, so the card neither moves nor opens.
        event.preventDefault();
        event.stopPropagation();
        if (holdDial(node.id, 'at', event.currentTarget) || at.driven) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        // For its arrow keys. A hand needs no ring to know where it is.
        event.currentTarget.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
        const [x] = place(event);
        // Taken by its handle it stays under the hand; anywhere else it comes there.
        const off = xOf(at.value) - x;
        hold.current = { pointer: event.pointerId, lift: Math.abs(off) <= HANDLE ? off : 0 };
        setInHand(true);
        setNear(null);
        if (!Math.abs(hold.current.lift)) drag(x);
    };
    const move = (event: PointerEvent<SVGSVGElement>) => {
        const by = place(event);
        const held = hold.current;
        if (held?.pointer === event.pointerId) drag(by[0] + held.lift);
        else if (event.buttons === 0) setNear(lineAt(by));
    };
    const up = () => {
        if (!hold.current) return;
        hold.current = null;
        setInHand(false);
        end();
    };
    const type = (event: KeyboardEvent) => {
        const step = event.shiftKey ? 0.01 : 0.05;
        const next = { ArrowLeft: at.value - step, ArrowDown: at.value - step, ArrowRight: at.value + step, ArrowUp: at.value + step, Home: 0, End: 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        slide(next);
    };
    const keep = (event: MouseEvent) => event.stopPropagation();

    const plus = (which: End) => <Hint {...HINTS.morphEnd}>
        <button
            type="button"
            className={`morph-fader__end${listening === which ? ' is-listening' : ''}`}
            aria-label={which === 'a' ? 'Set the left end' : 'Set the right end'}
            aria-pressed={listening === which}
            disabled={at.driven && Math.abs(now - (which === 'a' ? 0 : 1)) > SNAP}
            onMouseDown={keep}
            onClick={(event) => { event.stopPropagation(); listen(which); }}
        ><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5V10.5M1.5 6H10.5" /></svg></button>
    </Hint>;
    const read = lines.find((line) => line.place === near);
    const x = xOf(clamp(now, 0, 1));
    return <div className={`morph-fader${listening ? ` is-listening is-listening-${listening}` : ''}`} data-core-live-panel="ctl.morph">
        {plus('a')}
        <div className="morph-fader__way">
            <svg
                ref={svgRef}
                className={`morph-fader__draw${inHand ? ' is-held' : ''}${at.driven ? ' is-driven' : ''}`}
                viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                role="slider"
                tabIndex={0}
                aria-label={`${node.id} fader`}
                aria-valuemin={0}
                aria-valuemax={1}
                aria-valuenow={at.value}
                aria-valuetext={`${Math.round(at.value * 100)}%`}
                aria-disabled={at.driven || undefined}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                onLostPointerCapture={up}
                onPointerLeave={() => { if (!hold.current) setNear(null); }}
                onMouseDown={keep}
                onClick={keep}
                onDoubleClick={keep}
                onKeyDown={type}
                onKeyUp={end}
                onBlur={() => { if (!hold.current) end(); }}
            >
                <rect className="morph-fader__ground" width={WIDTH} height={HEIGHT} rx={10} />
                {lines.map((line) => <path
                    key={line.place}
                    className={`morph-fader__line${line.place === near ? ' is-near' : ''}`}
                    data-joined={line.to}
                    d={`M${FROM} ${yOf(line.a)}L${TO} ${yOf(line.b)}`}
                />)}
                {/* Where a hand wants it. The song is always a little ahead. */}
                {!inSong && Math.abs(at.value - now) > 0.01 && <path className="morph-fader__goal" d={`M${xOf(clamp(at.value, 0, 1))} ${EDGE}V${HEIGHT - EDGE}`} />}
                <g transform={`translate(${x} 0)`}>
                    <rect className="morph-fader__handle" x={-HANDLE / 2} width={HANDLE} height={HEIGHT} rx={HANDLE / 2} />
                    {lines.map((line) => {
                        const y = yOf(line.a + (line.b - line.a) * clamp(now, 0, 1));
                        return <path key={line.place} className="morph-fader__mark" d={`M${1.5 - HANDLE / 2} ${y}H${HANDLE / 2 - 1.5}`} />;
                    })}
                </g>
                {read && <text className="morph-fader__reads" x={WIDTH / 2} y={read.a + read.b > 1 ? HEIGHT - 10 : 18}>{read.name}</text>}
            </svg>
            {listening && !lines.length && <span className="morph-fader__cue">Turn any dial</span>}
            {'at' in from && socket}
        </div>
        {plus('b')}
    </div>;
}

/** The dials the fader turns, each with the name of its card and its own. */
function useJoined(node: GraphNode) {
    const binding = useCoreRuntime((state) => state.binding);
    const { prefix } = useMemo(() => {
        const { holder } = splitStoreId(node.id);
        return { prefix: holder === null ? '' : `${holder}/` };
    }, [node.id]);
    // The wires that leave it and what they go to, as one text: a card draws again when they change, and not with every cable of the patch.
    const wired = useGraphStore(useCallback((state) => [...state.connectionsByNode.get(node.id) ?? []].flatMap((id) => {
        const wire = state.connections.get(id);
        return wire?.sourceNodeId === node.id ? [`${wire.sourcePortId} ${id} ${state.nodes.get(wire.targetNodeId)?.name ?? ''}`] : [];
    }).sort().join('\n'), [node.id]));
    return useMemo(() => {
        const { holder, local } = splitStoreId(node.id);
        const level = binding && wired ? scopeOf(binding.model(), binding.session.insides, holder) : null;
        return level ? joinedTo(level.model, local).map((line) => {
            const [target, input] = splitRef(line.to);
            const card = useGraphStore.getState().nodes.get(`${prefix}${target}`);
            return { ...line, name: `${card ? (card.name ?? resolveNodeDefinition(card).name) : target}, ${portWords(input).toLowerCase()}` };
        }) : [];
        // What each dial holds at either end is in the card's own numbers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [binding, wired, node.id, node.data, prefix]);
}
