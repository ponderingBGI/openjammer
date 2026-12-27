import { forwardRef, memo, useImperativeHandle, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { bundleGeometry, cableHang, cablePath, cablePoint, sameWay, strandPath } from './cablePath';
import type { CableHang, CablePoint } from './cablePath';
import type { CableKind } from './Cable';
import { drawCable, lendCable, strokeOf } from './cableLook';
import type { CableHandle } from './cableLook';
import './Cable.css';

/** One wire of a bundle: its id and its two sockets. */
export interface CableBundleWire {
    id: string;
    start: CablePoint;
    end: CablePoint;
}

export interface CableBundleProps {
    /** The wires between the same two nodes, two or more. */
    wires: readonly CableBundleWire[];
    /** The points the rope is laid through, around what stands before it. */
    way?: readonly CablePoint[];
    /** What travels it — one colour for the whole bundle. */
    kind: CableKind;
    /** The ids of its wires that are chosen. All of them: the bundle is chosen. */
    selectedIds?: readonly string[];
    /** Drawn fanned out whatever the pointer does (a drag is near, a test). */
    open?: boolean;
    /** Click on the rope: choose every wire. */
    onSelectAll?: () => void;
    /** Click on one fanned-out wire: choose that one. */
    onSelectWire?: (id: string) => void;
    /** A button went down on the rope or its count: the start of a drag, or of a click. */
    onRopeMouseDown?: (event: ReactMouseEvent<SVGElement>) => void;
    /** Marks the rope's `<g>` for the canvas and tests. */
    ropeKey?: string;
    /** In hand, from a bundle handle or a rope being moved: its count by the pointer, nothing to click. */
    temp?: boolean;
}

/**
 * Several wires between the same two nodes, drawn as one cable: a heavier
 * rope with its count on it in a small pill, splitting into a thin strand
 * for each socket at either end. Pointing at it (or choosing it) fans it out
 * into its single wires, each of which can be chosen on its own; the rope
 * stays faint under them so the pointer keeps its place.
 *
 * Only SVG, like {@link Cable}: the canvas places it in its connections
 * layer and owns what a click or a drag does. Its {@link CableHandle} draws
 * the rope; the single wires stay at rest.
 */
const CableBundleBase = forwardRef<CableHandle, CableBundleProps>(function CableBundle({
    wires,
    way,
    kind,
    selectedIds = [],
    open = false,
    onSelectAll,
    onSelectWire,
    onRopeMouseDown,
    ropeKey,
    temp = false,
}, ref) {
    const root = useRef<SVGGElement>(null);
    const live = useRef<SVGGElement>(null);
    const hit = useRef<SVGPathElement>(null);
    const glow = useRef<SVGPathElement>(null);
    const body = useRef<SVGPathElement>(null);
    const pill = useRef<SVGGElement>(null);

    const chosen = new Set(selectedIds);
    const all = wires.length > 0 && wires.every((w) => chosen.has(w.id));
    const some = wires.some((w) => chosen.has(w.id));
    const { ropeStart, ropeEnd, one } = bundleGeometry(wires);
    const rest = cableHang(ropeStart, ropeEnd, way);
    const rope = cablePath(ropeStart, ropeEnd, rest);
    const at = temp ? ropeEnd : cablePoint(ropeStart, ropeEnd, rest, 0.5);
    /** The strands into the rope at its start, then those out of it at its end. */
    const strandsOf = (hang: CableHang) => (one ? [] : [
        ...wires.map((w) => strandPath(w.start, ropeStart, hang.a)),
        ...wires.map((w) => strandPath(w.end, ropeEnd, hang.b)),
    ]);
    const strands = useRef<SVGGElement>(null);
    /** The strands as they were drawn last: while the rope hangs still only what is in it moves. */
    const last = useRef<{ wires: readonly CableBundleWire[]; hang: CableHang; paths: string[] } | null>(null);
    const strandsNow = (hang: CableHang) => {
        if (last.current?.hang !== hang || last.current.wires !== wires) last.current = { wires, hang, paths: strandsOf(hang) };
        return last.current.paths;
    };
    const putPill = (middle: CablePoint) => {
        if (!temp) pill.current?.setAttribute('transform', `translate(${middle.x} ${middle.y})`);
    };
    useImperativeHandle(ref, () => ({
        draw(look) {
            drawCable(look, live.current, hit.current, glow.current, body.current);
            strandsNow(look.hang).forEach((d, i) => strands.current?.children[i]?.setAttribute('d', d));
            putPill(look.middle);
        },
        lend(look, far) {
            lendCable(look, live.current, hit.current);
            putPill(look.middle);
            return [
                ...strandsNow(look.hang).map((d) => strokeOf('strand', d, look.signal)),
                strokeOf('glow', look.curve, look.signal),
                strokeOf(one ? 'wire' : 'bundled', look.curve, look.signal, far),
            ];
        },
        get root() { return root.current; },
    }));
    const count = String(wires.length);
    const pillWidth = 10 + count.length * 7;
    const states = [open || some ? 'is-open' : '', all ? 'is-selected' : '', temp ? 'is-temp' : ''].filter(Boolean);

    return (
        <g
            ref={root}
            className={['oj-bundle', `oj-bundle--${kind}`, ...states].join(' ')}
            data-cable-rope={ropeKey}
            data-cable-count={wires.length}
        >
            {/* The rope's click target, under everything; wider while fanned so the pointer keeps the fan. */}
            <path
                ref={hit}
                d={rope}
                className="oj-bundle__hit"
                onMouseDown={onRopeMouseDown}
                onClick={onSelectAll ? (e) => { e.stopPropagation(); onSelectAll(); } : undefined}
            />
            <g ref={live} className="oj-bundle__rope" aria-hidden="true">
                <g ref={strands}>
                    {strandsOf(rest).map((d, i) => (
                        <path key={i} d={d} className={`oj-cable oj-cable--${kind} oj-bundle__strand`} />
                    ))}
                </g>
                <path ref={glow} d={rope} className={`oj-cable__glow oj-cable--${kind}`} />
                <path ref={body} d={rope} className={`oj-cable oj-cable--${kind} ${one ? '' : 'is-bundled '}oj-bundle__body${all ? ' is-selected' : ''}${temp ? ' is-temp' : ''}`} />
            </g>
            <g className="oj-bundle__fan">
                {wires.map((w) => {
                    const d = cablePath(w.start, w.end, cableHang(w.start, w.end, way));
                    const picked = chosen.has(w.id);
                    return (
                        <g key={w.id} className={`oj-cable-group${picked ? ' is-selected' : ''}`} data-cable-wire={w.id}>
                            <path
                                d={d}
                                className="oj-cable__hit oj-bundle__wire-hit"
                                onClick={onSelectWire ? (e) => { e.stopPropagation(); onSelectWire(w.id); } : undefined}
                            />
                            <path d={d} className={`oj-cable oj-cable--${kind}${picked ? ' is-selected' : ''}`} />
                        </g>
                    );
                })}
            </g>
            {/* The count, on the rope: a tinted pill with a number, no dot. Over the fanned
                wires, so it always takes the whole cable, to choose or to drag. */}
            <g
                ref={pill}
                className="oj-bundle__count"
                transform={`translate(${at.x} ${at.y})`}
                aria-hidden="true"
                onMouseDown={onRopeMouseDown}
                onClick={onSelectAll ? (e) => { e.stopPropagation(); onSelectAll(); } : undefined}
            >
                <rect x={-pillWidth / 2} y={-8} width={pillWidth} height={16} rx={8} />
                <text x={0} y={0.5} textAnchor="middle" dominantBaseline="central">{count}</text>
            </g>
        </g>
    );
});

const samePoint = (a: CablePoint, b: CablePoint) => a.x === b.x && a.y === b.y;

/** Skip the render when nothing drawn changed: the canvas makes new arrays every pass. */
function areEqual(prev: CableBundleProps, next: CableBundleProps): boolean {
    if (prev.wires.length !== next.wires.length) return false;
    for (let i = 0; i < prev.wires.length; i++) {
        const a = prev.wires[i]!;
        const b = next.wires[i]!;
        if (a.id !== b.id || !samePoint(a.start, b.start) || !samePoint(a.end, b.end)) return false;
    }
    const prevSel = prev.selectedIds ?? [];
    const nextSel = next.selectedIds ?? [];
    return (
        sameWay(prev.way, next.way) &&
        prev.kind === next.kind &&
        prev.open === next.open &&
        prev.ropeKey === next.ropeKey &&
        prev.temp === next.temp &&
        prev.onSelectAll === next.onSelectAll &&
        prev.onSelectWire === next.onSelectWire &&
        prev.onRopeMouseDown === next.onRopeMouseDown &&
        prevSel.length === nextSel.length &&
        prevSel.every((id, i) => id === nextSel[i])
    );
}

export const CableBundle = memo(CableBundleBase, areEqual);
