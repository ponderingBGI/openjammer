/**
 * An instrument or an effect as a picture of its sound (`drawing.ts`), with beads
 * to take hold of. A bead goes exactly where the hand goes. What a cable or a device's
 * control turns moves here by itself, and what changes in any other way, by a
 * dial or an undo, goes there on a spring. It is lit by the sound that comes
 * out, as loud as that is.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { NodeFold, SegmentedControl, useNodeRest } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../../engine/types';
import { readCable } from '../../../core/cableFeed';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { holdDial } from '../../../midi/deviceStore';
import { Pose } from '../../../motion/spring';
import { useGraphStore } from '../../../store/graphStore';
import { useGestureBracket } from '../nodeControls';
import { useSocket } from '../sockets';
import { useDialled } from '../useDialled';
import { HEIGHT, MOST_PORTS, WIDTH, type Drawing, type Paths, type Point, type Sound, type Values } from './drawing';
import { DRAWINGS } from './drawings';
import './SoundPicture.css';

/** How near a bead a press takes hold of it. */
const REACH = 24;
/** How much of the hand's way a bead goes with Shift held. */
const FINE = 0.15;
/** A change further than this is a new place to go to, and swings a little there. A smaller one is a dial being turned. */
const FAR = 10;

/** From the back to the front. */
const PARTS = ['before', 'line', 'body'] as const satisfies readonly (keyof Paths)[];

interface Hold {
    pointer: number;
    bead: number;
    /** Where the bead would be with nothing to stop it, and where the hand was last. */
    x: number;
    y: number;
    lastX: number;
    lastY: number;
}

export function SoundPicture({ node, kind }: { node: GraphNode; kind: string }) {
    const drawing = DRAWINGS[kind]!;
    const data = node.data as Record<string, unknown>;
    const turners = useTurners(node.id, drawing.ports, data);
    const held = drawing.ports.map((port) => turners[port]!.value).join(' ');
    const values: Values = useMemo(() => {
        const numbers = held.split(' ').map(Number);
        return Object.fromEntries(drawing.ports.map((port, i) => [port, numbers[i]!]));
    }, [drawing, held]);

    const spec = useCoreRuntime((state) => state.binding?.session.kinds.get(kind));
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const { begin, end } = useGestureBracket();

    const svgRef = useRef<SVGSVGElement>(null);
    const hold = useRef<Hold | null>(null);
    /** The bead the hand is at. */
    const [near, setNear] = useState<number | null>(null);
    const [inHand, setInHand] = useState(false);

    const sound = useRef<Sound | undefined>(undefined);
    // One picture that turns into another of the same paths goes on from where it was.
    const { paths } = drawing;
    const beads = useRef(drawing.beads);
    useLayoutEffect(() => { beads.current = drawing.beads; }, [drawing]);
    const pose = useMemo(() => new Pose((at) => draw(svgRef.current, paths(at, sound.current), beads.current, at)), [paths]);
    useEffect(() => () => pose.stop(), [pose]);
    const hub = useCoreRuntime((state) => state.hub);
    useEffect(() => hub?.subscribe(`${node.id}.audio`, (said) => {
        const heard = said === undefined ? undefined : readCable({ flow: 'stream', type: 'audio' }, said);
        sound.current = heard?.carries === 'sound' ? heard : undefined;
        // As the ear hears it: a sound half as loud is not half as bright.
        svgRef.current?.style.setProperty('--loud', String(Math.min(1, (sound.current?.peak ?? 0) ** 0.5)));
        pose.again();
    }), [hub, node.id, pose]);
    useLayoutEffect(() => {
        const target = drawing.pose(values);
        if (hold.current) pose.jump(target);
        else if (pose.from(target) > FAR) pose.to(target, { response: 0.36, damping: 0.62 });
        else pose.to(target, { response: 0.12 });
    }, [drawing, pose, values]);

    /** Whether a bead goes anywhere under a hand: not where cables turn all of it. */
    const loose = (index: number) => [drawing.beads[index]!.x, drawing.beads[index]!.y].some((way) => way && !turners[way.port]!.driven);
    /** The hand, in the drawing's units. */
    const place = (event: { clientX: number; clientY: number }): [number, number] => {
        const box = svgRef.current!.getBoundingClientRect();
        return [((event.clientX - box.left) / (box.width || WIDTH)) * WIDTH, ((event.clientY - box.top) / (box.height || HEIGHT)) * HEIGHT];
    };
    const beadAt = ([x, y]: [number, number]): number | null => {
        const at = drawing.pose(values);
        let best: number | null = null;
        let nearest = REACH;
        drawing.beads.forEach((bead, i) => {
            const [bx, by] = bead.at(at);
            const far = Math.hypot(bx - x, by - y);
            if (far >= nearest || !loose(i)) return;
            nearest = far;
            best = i;
        });
        return best;
    };

    const set = (wanted: Record<string, number>) => {
        const own: Record<string, number> = {};
        for (const [port, value] of Object.entries(wanted)) {
            const { min = 0, max = 1 } = spec?.in.find((one) => one.name === port) ?? {};
            // Four figures are more than an ear or a hand can tell apart.
            const next = Math.min(max, Math.max(min, Number(value.toPrecision(4))));
            const turner = turners[port]!;
            if (turner.driven || next === turner.value) continue;
            if (turner.turn) turner.turn(next);
            else own[port] = next;
        }
        if (!Object.keys(own).length) return;
        begin();
        updateNodeData<NodeData>(node.id, own);
    };

    const press = (event: PointerEvent<SVGSVGElement>) => {
        if (event.button !== 0) return;
        const at = place(event);
        const index = beadAt(at);
        if (index === null) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        const bead = drawing.beads[index]!;
        const [x, y] = bead.at(drawing.pose(values));
        hold.current = { pointer: event.pointerId, bead: index, x, y, lastX: at[0], lastY: at[1] };
        setNear(index);
        setInHand(true);
        holdDial(node.id, (bead.x ?? bead.y)!.port);
    };
    const move = (event: PointerEvent<SVGSVGElement>) => {
        const at = place(event);
        const now = hold.current;
        if (!now || now.pointer !== event.pointerId) {
            if (event.buttons === 0) setNear(beadAt(at));
            return;
        }
        const by = event.shiftKey ? FINE : 1;
        now.x += (at[0] - now.lastX) * by;
        now.y += (at[1] - now.lastY) * by;
        [now.lastX, now.lastY] = at;
        const { x, y } = drawing.beads[now.bead]!;
        set({ ...(x ? { [x.port]: x.value(now.x, values) } : {}), ...(y ? { [y.port]: y.value(now.y, values) } : {}) });
    };
    const letGo = () => {
        if (!hold.current) return;
        hold.current = null;
        setInHand(false);
        end();
    };
    /** The press was the bead's, so the card neither moves nor opens with it. */
    const keep = (event: MouseEvent) => {
        if (near !== null) event.stopPropagation();
    };
    const startOver = (event: MouseEvent) => {
        if (near === null) return;
        event.stopPropagation();
        const { x, y } = drawing.beads[near]!;
        const start = (port: string) => Number(spec?.in.find((one) => one.name === port)?.default ?? values[port]);
        set(Object.fromEntries([x, y].flatMap((way) => (way ? [[way.port, start(way.port)]] : []))));
        end();
    };

    return <svg
        ref={svgRef}
        className={`sound-picture${inHand ? ' is-held' : near !== null ? ' is-near' : ''}`}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={drawing.beads.map((bead) => bead.reads(values)).join(', ')}
        data-sound-picture={kind}
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        onLostPointerCapture={letGo}
        onPointerLeave={() => { if (!hold.current) setNear(null); }}
        onMouseDown={keep}
        onClick={keep}
        onDoubleClick={startOver}
    >
        {PARTS.map((part) => <path key={part} className={`sound-picture__${part}`} data-part={part} />)}
        {drawing.beads.map((_, i) => <g key={i} data-bead={i} className={`sound-picture__bead${near === i ? ' is-near' : ''}${loose(i) ? '' : ' is-driven'}`}><circle r="5.5" /></g>)}
        {near !== null && <text className="sound-picture__reads" {...clearOf(drawing.beads[near]!.at(drawing.pose(values)))}>{drawing.beads[near]!.reads(values)}</text>}
    </svg>;
}

/** Who turns each input of a picture, and what it holds. */
function useTurners(node: string, ports: readonly string[], data: Record<string, unknown>): Readonly<Record<string, ReturnType<typeof useDialled>>> {
    const from = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const of = (port: string | undefined): [string, string | undefined, number] => [node, port && from[port], Number((port && data[port]) ?? 0)];
    // As many as a picture has at most: a hook is asked for the same number of times however many this one has.
    const all: { length: typeof MOST_PORTS } & readonly ReturnType<typeof useDialled>[] = [
        useDialled(...of(ports[0])), useDialled(...of(ports[1])), useDialled(...of(ports[2])),
        useDialled(...of(ports[3])), useDialled(...of(ports[4])), useDialled(...of(ports[5])),
    ];
    return Object.fromEntries(ports.map((port, i) => [port, all[i]!]));
}

/** The upper right corner, or the left one while the bead is there. */
const clearOf = ([x, y]: Point) => (x > WIDTH * 0.5 && y < 32 ? { x: 8, y: 16 } : { x: WIDTH - 8, y: 16, textAnchor: 'end' as const });

/** Put the drawing on the screen as it is at a pose, with no React in between. */
function draw(svg: SVGSVGElement | null, paths: Paths, beads: Drawing['beads'], at: readonly number[]): void {
    if (!svg) return;
    for (const part of PARTS) svg.querySelector(`[data-part="${part}"]`)?.setAttribute('d', paths[part]);
    beads.forEach((bead, i) => svg.querySelector(`[data-bead="${i}"]`)?.setAttribute('transform', `translate(${bead.at(at).map((n) => n.toFixed(2)).join(' ')})`));
}

/** The filter's four ways, each as its curve. */
const MODES = [
    { hint: 'Low-pass', path: 'M2 6H11C15 6 16 9 18 14' },
    { hint: 'High-pass', path: 'M4 14C6 9 7 6 11 6H20' },
    { hint: 'Band-pass', path: 'M3 14C7 13 8 5 11 5S15 13 19 14' },
    { hint: 'Notch', path: 'M2 6H7C10 6 10 14 11 14S12 6 15 6H20' },
];

/** Which of its four ways a filter goes, in the fold; a cable that chooses brings it out. */
export function FilterModes({ node }: { node: GraphNode }) {
    const data = node.data as Record<string, unknown>;
    const from = ((data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>).mode;
    const { value, driven, turn } = useDialled(node.id, from, Number(data.mode ?? 0));
    const socket = useSocket('mode');
    const { tucked } = useNodeRest();
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    return <NodeFold shown={Boolean(from) && !tucked?.('mode')}>
        <div className="sound-picture__modes" onMouseDown={(event) => event.stopPropagation()}>
            {socket}
            <SegmentedControl
                aria-label={`${node.id} mode`}
                value={String(Math.min(3, Math.max(0, Math.round(value))))}
                disabled={driven}
                onChange={(next) => (turn ? turn(Number(next)) : updateNodeData<NodeData>(node.id, { mode: Number(next) }))}
                options={MODES.map(({ hint, path }, i) => ({
                    value: String(i),
                    hint: { hint },
                    label: <svg viewBox="0 0 22 20" width="22" height="20" role="img" aria-label={hint}><path d={path} /></svg>,
                }))}
            />
        </div>
    </NodeFold>;
}
