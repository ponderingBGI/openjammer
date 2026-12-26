/**
 * The face of an organ: its nine drawbars, pulled out of their rail, and the
 * speaker that turns. A bar goes with the hand and falls into the nearest of
 * its eight notches, and a hand that goes across takes one bar after the
 * other along, as an organist does with the flat of it. With Shift it goes
 * slowly, and stays between two notches. A press on the speaker lets it go
 * fast or slow, and it takes its time to get there, the drum longer than the
 * horn. All of it is lit by the sound that comes out.
 */

import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { NodeFold, useNodeRest } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../../engine/types';
import { readPeak } from '../../../core/cableFeed';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useSeenOutput } from '../../../core/inSight';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { holdDial } from '../../../midi/deviceStore';
import { everyLiveInCard } from '../../../motion/live';
import { prefersReducedMotion, Spring } from '../../../motion/spring';
import { useGraphStore } from '../../../store/graphStore';
import { useGestureBracket } from '../nodeControls';
import { SocketContext } from '../sockets';
import { useDialled } from '../useDialled';
import { ALL_OUT, barAt, BARS, BARS_WIDTH, CAP, COLUMN, DRUM, HEIGHT, HORN, NOTCH, outAt, passed, RAIL, SPEAKER, turn, WIDTH, xOf, yOf, type Turning } from './organ';
import { put, putStyle } from './put';
import './Drawbars.css';

/** How much of the hand's way a bar goes with Shift held. */
const FINE = 0.15;
/** How far the hand leaves a bar to the side before it takes the others along. */
const ASIDE = COLUMN * 0.85;
/** Seconds the speaker goes on turning on the screen after the last sound, or after it was pressed in silence. */
const LINGERS = 2.5;
/** What nobody could hear. */
const SILENT = 0.0005;

interface Hold {
    pointer: number;
    bar: number;
    /** Where the bar's end is under the hand, and where the hand was last. */
    end: number;
    at: readonly [number, number];
    /** The hand went to the side, and pulls every bar it comes by. */
    across: boolean;
}

export function Drawbars({ node, kind }: { node: GraphNode; kind: string }) {
    const data = node.data as Record<string, unknown>;
    const from = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const bars = useBars(node.id, from, data);
    const rotor = useDialled(node.id, 'rotor', from.rotor, Number(data.rotor ?? 0));
    const fast = rotor.value >= 0.5;
    const outs = bars.map(({ value }) => Math.min(ALL_OUT, Math.max(0, value)));

    const spec = useCoreRuntime((state) => state.binding?.session.kinds.get(kind));
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const { begin, end } = useGestureBracket();
    const svgRef = useRef<SVGSVGElement>(null);
    const hold = useRef<Hold | null>(null);
    const [near, setNear] = useState<number | 'speaker' | null>(null);
    const [inHand, setInHand] = useState(false);
    /** The bar the keys of the computer are at. */
    const [chosen, setChosen] = useState(0);
    const [focused, setFocused] = useState(false);

    const [springs] = useState(() => BARS.map(() => new Spring(0, { rest: 0.05 })));
    useLayoutEffect(() => {
        springs.forEach((spring, bar) => spring.drawnBy((out) => svgRef.current?.querySelector(`[data-bar="${bar}"] > g`)?.setAttribute('transform', `translate(0 ${out.toFixed(2)})`)));
        return () => springs.forEach((spring) => spring.stop());
    }, [springs]);
    const drawn = useRef(false);
    const places = outs.join(' ');
    useLayoutEffect(() => {
        places.split(' ').forEach((out, bar) => {
            const spring = springs[bar]!;
            const target = Number(out) * NOTCH;
            // The one in the hand is where the hand is.
            if (hold.current && !hold.current.across && hold.current.bar === bar) return;
            if (!drawn.current) spring.jump(target);
            else if (spring.goal !== target || spring.value !== target) spring.to(target, { response: 0.17, damping: 0.55 });
        });
        drawn.current = true;
    }, [places, springs]);

    const speaker = useSpeaker(svgRef, node.id, rotor.value, Number(data.rotary ?? 1) > 0);

    const set = (wanted: ReadonlyArray<readonly [bar: number, out: number]>) => {
        const own: Record<string, number> = {};
        for (const [bar, out] of wanted) {
            const { driven, turn: pull, value } = bars[bar]!;
            if (driven || out === value) continue;
            if (pull) pull(out);
            else own[BARS[bar]!.port] = out;
        }
        if (!Object.keys(own).length) return;
        begin();
        updateNodeData<NodeData>(node.id, own);
    };
    const pressSpeaker = () => {
        if (rotor.driven) return;
        const next = fast ? 0 : 1;
        speaker.wake();
        if (rotor.turn) return rotor.turn(next);
        begin();
        updateNodeData<NodeData>(node.id, { rotor: next });
        end();
    };

    /** The hand, in the drawing's units. */
    const place = (event: PointerEvent): [number, number] => {
        const box = svgRef.current!.getBoundingClientRect();
        return [((event.clientX - box.left) / (box.width || WIDTH)) * WIDTH, ((event.clientY - box.top) / (box.height || HEIGHT)) * HEIGHT];
    };
    const under = ([x, y]: readonly [number, number]) => {
        if (x < BARS_WIDTH) return barAt(x);
        return Math.hypot(x - SPEAKER.x, y - SPEAKER.y) <= SPEAKER.r + 3 ? 'speaker' as const : null;
    };
    /** Between two notches only for a hand that goes slowly. */
    const notch = (out: number, event: { shiftKey: boolean }) => (event.shiftKey ? Math.round(out * 100) / 100 : Math.round(out));

    const down = (event: PointerEvent<SVGSVGElement>) => {
        if (event.button !== 0 || hold.current) return;
        const at = place(event);
        const on = under(at);
        if (on === null) return;
        // The press is the bar's, so the card neither moves nor lets go of its choice.
        event.preventDefault();
        event.stopPropagation();
        setNear(on);
        if (on === 'speaker') return pressSpeaker();
        if (holdDial(node.id, BARS[on]!.port, event.currentTarget)) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        setChosen(on);
        const cap = yOf(outs[on]!);
        const onCap = Math.abs(cap - at[1]) <= CAP / 2 + 3;
        hold.current = { pointer: event.pointerId, bar: on, end: onCap ? cap : at[1], at, across: false };
        setInHand(true);
        if (onCap || bars[on]!.driven) return;
        // Pressed beside its end, the bar comes to the hand.
        springs[on]!.to(outAt(at[1]) * NOTCH, { response: 0.12, damping: 0.8 });
        set([[on, notch(outAt(at[1]), event)]]);
    };
    const move = (event: PointerEvent<SVGSVGElement>) => {
        const at = place(event);
        const now = hold.current;
        if (!now || now.pointer !== event.pointerId) {
            if (event.buttons === 0) setNear(under(at));
            return;
        }
        if (!now.across && Math.abs(at[0] - xOf(now.bar)) > ASIDE) now.across = true;
        now.end += (at[1] - now.at[1]) * (event.shiftKey ? FINE : 1);
        const lift = now.end - at[1];
        if (now.across) {
            set(passed(now.at, at).map(([bar, y]) => [bar, notch(outAt(y + lift), event)] as const));
            now.bar = barAt(at[0]);
            setNear(now.bar);
            setChosen(now.bar);
        } else if (!bars[now.bar]!.driven) {
            const out = outAt(now.end);
            springs[now.bar]!.jump(out * NOTCH);
            set([[now.bar, notch(out, event)]]);
        }
        now.at = at;
    };
    const up = () => {
        const now = hold.current;
        if (!now) return;
        hold.current = null;
        // Let go between two notches, it falls into the one it is at.
        springs[now.bar]!.to(outs[now.bar]! * NOTCH, { response: 0.17, damping: 0.5 });
        setInHand(false);
        end();
    };
    /** The press was the picture's, so the card neither moves nor opens with it. */
    const keep = (event: MouseEvent) => { if (near !== null) event.stopPropagation(); };
    const startOver = (event: MouseEvent) => {
        if (near === null) return;
        event.stopPropagation();
        if (near === 'speaker') return;
        const { port } = BARS[near]!;
        set([[near, Number(spec?.in.find((one) => one.name === port)?.default ?? outs[near])]]);
        end();
    };

    const focusBar = (bar: number) => svgRef.current?.querySelector<SVGGElement>(`[data-bar="${bar}"]`)?.focus({ preventScroll: true });
    const type = (event: KeyboardEvent, bar: number) => {
        const out = outs[bar]!;
        // The way it is seen: down pulls it out.
        const next = { ArrowDown: Math.floor(out) + 1, ArrowUp: Math.ceil(out) - 1, PageDown: ALL_OUT, PageUp: 0 }[event.key];
        if (next !== undefined) set([[bar, Math.min(ALL_OUT, Math.max(0, next))]]);
        else if (event.key === 'ArrowLeft') focusBar(Math.max(0, bar - 1));
        else if (event.key === 'ArrowRight') focusBar(Math.min(BARS.length - 1, bar + 1));
        else if (event.key === 'Home') focusBar(0);
        else if (event.key === 'End') focusBar(BARS.length - 1);
        else return;
        event.preventDefault();
        event.stopPropagation();
    };

    const named = near === 'speaker' ? null : near ?? (focused ? chosen : null);
    return <div className="drawbars">
        <svg
            ref={svgRef}
            className={`drawbars__draw${inHand ? ' is-held' : near === 'speaker' ? ' is-at-speaker' : near !== null ? bars[near]!.driven ? ' is-at-driven' : ' is-near' : ''}`}
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            role="group"
            aria-label={`${node.id} drawbars`}
            data-drawbars={kind}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onLostPointerCapture={up}
            onPointerLeave={() => { if (!hold.current) setNear(null); }}
            onMouseDown={(event) => { keep(event); if (near !== null) event.preventDefault(); }}
            onClick={keep}
            onDoubleClick={startOver}
            onKeyUp={end}
            onFocus={(event) => setFocused(event.target.matches(':focus-visible'))}
            onBlur={() => { setFocused(false); if (!hold.current) end(); }}
        >
            {BARS.map(({ port, foot, make }, bar) => <g
                key={port}
                data-bar={bar}
                className={`drawbars__bar drawbars__bar--${make}${named === bar ? ' is-near' : ''}${bars[bar]!.driven ? ' is-driven' : ''}`}
                role="slider"
                tabIndex={bar === chosen ? 0 : -1}
                aria-label={`Drawbar ${foot}`}
                aria-orientation="vertical"
                aria-valuemin={0}
                aria-valuemax={ALL_OUT}
                aria-valuenow={outs[bar]!}
                aria-disabled={bars[bar]!.driven || undefined}
                onFocus={() => setChosen(bar)}
                onKeyDown={(event) => type(event, bar)}
            >
                <g>
                    <rect className="drawbars__stem" x={bar * COLUMN + 5} y={RAIL - ALL_OUT * NOTCH - 4} width={COLUMN - 10} height={ALL_OUT * NOTCH + 8} />
                    <path className="drawbars__notches" d={Array.from({ length: ALL_OUT }, (_, i) => `M${bar * COLUMN + 7.5} ${RAIL - (i + 0.5) * NOTCH}h${COLUMN - 15}`).join('')} />
                    <rect className="drawbars__cap" x={bar * COLUMN + 1.5} y={RAIL} width={COLUMN - 3} height={CAP} rx={4} />
                    <rect className="drawbars__sheen" x={bar * COLUMN + 4} y={RAIL + CAP - 6} width={COLUMN - 8} height={2.5} rx={1.25} />
                </g>
            </g>)}
            <rect className="drawbars__rail" width={BARS_WIDTH} height={RAIL} rx={5} />
            <Speaker fast={fast} driven={rotor.driven} press={pressSpeaker} />
            {named !== null && <text className="drawbars__reads" x={Math.min(BARS_WIDTH - 24, Math.max(24, xOf(named)))} y={RAIL - 5}>{`${BARS[named]!.foot} ${Number(outs[named]!.toFixed(2))}`}</text>}
        </svg>
        <BarSockets from={from} />
    </div>;
}

/** A turning speaker from above: a horn over a drum with an opening at one side. */
function Speaker({ fast, driven, press }: { fast: boolean; driven: boolean; press: () => void }) {
    const { x, y, r } = SPEAKER;
    return <g
        className={`drawbars__speaker${fast ? ' is-fast' : ''}${driven ? ' is-driven' : ''}`}
        transform={`translate(${x} ${y})`}
        role="switch"
        tabIndex={0}
        aria-checked={fast}
        aria-label="Fast speaker"
        aria-disabled={driven || undefined}
        onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) press();
        }}
    >
        <circle className="drawbars__box" r={r} />
        <g data-turns="drum"><path className="drawbars__drum" d={`M0 0L${(r - 4) * 0.5} ${(r - 4) * 0.866}A${r - 4} ${r - 4} 0 1 1 ${(r - 4) * 0.5} ${-(r - 4) * 0.866}Z`} /></g>
        <g data-turns="horn">
            <path className="drawbars__horn" d="M-9 -2.2H2C8 -2.6 11 -4.5 14.5 -8.5V8.5C11 4.5 8 2.6 2 2.2H-9A2.2 2.2 0 0 1 -9 -2.2Z" />
            <circle className="drawbars__hub" r={3.6} />
        </g>
    </g>;
}

/** Turns the speaker on the screen while something sounds, at the speeds of the one that is heard, and lights the picture. */
function useSpeaker(svg: { current: SVGSVGElement | null }, node: string, rotor: number, turns: boolean): { wake: () => void } {
    const now = useRef({ horn: { speed: 0, place: 0.93 } as Turning, drum: { speed: 0, place: 0.3 } as Turning, since: Infinity, rotor, turns });
    const parts = useRef<{ horn: SVGGElement | null; drum: SVGGElement | null }>({ horn: null, drum: null });
    const stop = useRef<(() => void) | null>(null);
    useLayoutEffect(() => {
        now.current.rotor = rotor;
        now.current.turns = turns;
    }, [rotor, turns]);
    useLayoutEffect(() => {
        parts.current = {
            horn: svg.current?.querySelector<SVGGElement>('[data-turns="horn"]') ?? null,
            drum: svg.current?.querySelector<SVGGElement>('[data-turns="drum"]') ?? null,
        };
    }, [svg]);
    const [run] = useState(() => {
        const draw = () => {
            put(parts.current.horn, 'transform', `rotate(${(now.current.horn.place * 360).toFixed(1)})`);
            put(parts.current.drum, 'transform', `rotate(${(now.current.drum.place * 360).toFixed(1)})`);
        };
        const wake = () => {
            now.current.since = 0;
            if (stop.current || prefersReducedMotion() || typeof requestAnimationFrame !== 'function') return;
            stop.current = everyLiveInCard((seconds) => {
                const at = now.current;
                const by = Math.min(0.064, Math.max(0, seconds));
                at.since += by;
                const to = at.turns && at.since < LINGERS ? at.rotor : null;
                at.horn = turn(at.horn, HORN, to, by);
                at.drum = turn(at.drum, DRUM, to, by);
                draw();
                if (to !== null || at.horn.speed > 0.02 || at.drum.speed > 0.02) return false;
                stop.current = null;
                return true;
            });
        };
        const hear = (said: string | undefined) => {
            const peak = said === undefined ? 0 : readPeak(said);
            // As the ear hears it: a sound half as loud is not half as bright.
            putStyle(svg.current, '--loud', Math.min(1, Math.max(0, peak) ** 0.5).toFixed(2));
            if (peak > SILENT) wake();
        };
        return { draw, wake, hear };
    });
    useLayoutEffect(() => run.draw(), [run]);
    useEffect(() => () => { stop.current?.(); stop.current = null; }, []);
    useSeenOutput(`${node}.audio`, run.hear);
    return run;
}

/** The socket of each bar under it and of the speaker under that, once the card is open or a cable has one. */
function BarSockets({ from }: { from: Readonly<Record<string, string>> }) {
    const socketOf = useContext(SocketContext);
    const { tucked } = useNodeRest();
    const ports = [...BARS.map(({ port }) => port), 'rotor'];
    return <NodeFold shown={ports.some((port) => port in from && !tucked?.(port))}>
        <div className="drawbars__sockets">{ports.map((port) => <span key={port}>{socketOf(port)}</span>)}</div>
    </NodeFold>;
}

/** How far out each bar is, and who pulls it. */
function useBars(node: string, from: Readonly<Record<string, string>>, data: Readonly<Record<string, unknown>>): ReadonlyArray<ReturnType<typeof useDialled>> {
    const of = (bar: number): Parameters<typeof useDialled> => {
        const { port } = BARS[bar]!;
        return [node, port, from[port], Number(data[port] ?? 0)];
    };
    // There are always nine: a hook is asked for the same number of times.
    return [useDialled(...of(0)), useDialled(...of(1)), useDialled(...of(2)), useDialled(...of(3)), useDialled(...of(4)), useDialled(...of(5)), useDialled(...of(6)), useDialled(...of(7)), useDialled(...of(8))];
}
