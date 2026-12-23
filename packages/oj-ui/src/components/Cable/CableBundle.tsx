import { memo } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent } from 'react';
import { bundleGeometry, cablePath } from './cablePath';
import type { CablePoint } from './cablePath';
import type { CableKind } from './Cable';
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
    /** What travels it — one colour for the whole bundle. */
    kind: CableKind;
    /** The ids of its wires that are chosen. All of them: the bundle is chosen. */
    selectedIds?: readonly string[];
    /** Live signal, 0..1, of the loudest wire. */
    signalLevel?: number;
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
    /** In hand, from a bundle handle or a rope being moved: dashed, its count by the pointer, nothing to click. */
    temp?: boolean;
    /** Picked up and being moved: drawn faint where it was until it lands. */
    lifted?: boolean;
}

const near = (a: CablePoint, b: CablePoint) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;

/**
 * Several wires between the same two nodes, drawn as one cable: a heavier
 * rope with its count on it in a small pill, splitting into a thin strand
 * for each socket at either end. Pointing at it (or choosing it) fans it out
 * into its single wires, each of which can be chosen on its own; the rope
 * stays faint under them so the pointer keeps its place.
 *
 * Only SVG, like {@link Cable}: the canvas places it in its connections
 * layer and owns what a click or a drag does.
 */
function CableBundleBase({
    wires,
    kind,
    selectedIds = [],
    signalLevel = 0,
    open = false,
    onSelectAll,
    onSelectWire,
    onRopeMouseDown,
    ropeKey,
    temp = false,
    lifted = false,
}: CableBundleProps) {
    const chosen = new Set(selectedIds);
    const all = wires.length > 0 && wires.every((w) => chosen.has(w.id));
    const some = wires.some((w) => chosen.has(w.id));
    // Between two cards at rest all of them run from one socket to one socket: that is one cable.
    const one = wires.length > 0 && wires.every((w) => near(w.start, wires[0]!.start) && near(w.end, wires[0]!.end));
    const geometry = bundleGeometry(wires);
    const middle = geometry.middle;
    const ropeStart = one ? wires[0]!.start : geometry.ropeStart;
    const ropeEnd = one ? wires[0]!.end : geometry.ropeEnd;
    const rope = cablePath(ropeStart, ropeEnd);
    const signal = Math.max(0, Math.min(1, signalLevel));
    const style = { '--oj-cable-signal': signal.toFixed(3) } as CSSProperties;
    const count = String(wires.length);
    const pillWidth = 10 + count.length * 7;
    const states = [open || some ? 'is-open' : '', all ? 'is-selected' : '', signal === 0 ? 'is-quiet' : '', temp ? 'is-temp' : '', lifted ? 'is-lifted' : ''].filter(Boolean);

    return (
        <g
            className={['oj-bundle', `oj-bundle--${kind}`, ...states].join(' ')}
            data-cable-rope={ropeKey}
            data-cable-count={wires.length}
        >
            {/* The rope's click target, under everything; wider while fanned so the pointer keeps the fan. */}
            <path
                d={rope}
                className="oj-bundle__hit"
                onMouseDown={onRopeMouseDown}
                onClick={onSelectAll ? (e) => { e.stopPropagation(); onSelectAll(); } : undefined}
            />
            <g className="oj-bundle__rope" aria-hidden="true">
                {!one && wires.map((w) => (
                    <path key={`s${w.id}`} d={cablePath(w.start, ropeStart)} className={`oj-cable oj-cable--${kind} oj-bundle__strand`} style={style} />
                ))}
                {!one && wires.map((w) => (
                    <path key={`e${w.id}`} d={cablePath(ropeEnd, w.end)} className={`oj-cable oj-cable--${kind} oj-bundle__strand`} style={style} />
                ))}
                <path d={rope} className={`oj-cable oj-cable--${kind} ${one ? '' : 'is-bundled '}oj-bundle__body${all ? ' is-selected' : ''}${temp ? ' is-temp' : ''}`} style={style} />
            </g>
            <g className="oj-bundle__fan">
                {wires.map((w) => {
                    const d = cablePath(w.start, w.end);
                    const picked = chosen.has(w.id);
                    return (
                        <g key={w.id} className={`oj-cable-group${picked ? ' is-selected' : ''}`} data-cable-wire={w.id}>
                            <path
                                d={d}
                                className="oj-cable__hit oj-bundle__wire-hit"
                                onClick={onSelectWire ? (e) => { e.stopPropagation(); onSelectWire(w.id); } : undefined}
                            />
                            <path d={d} className={`oj-cable oj-cable--${kind}${picked ? ' is-selected' : ''}`} style={style} />
                        </g>
                    );
                })}
            </g>
            {/* The count, on the rope: a tinted pill with a number, no dot. Over the fanned
                wires, so it always takes the whole cable, to choose or to drag. */}
            <g
                className="oj-bundle__count"
                transform={`translate(${temp ? ropeEnd.x : middle.x} ${temp ? ropeEnd.y : middle.y})`}
                aria-hidden="true"
                onMouseDown={onRopeMouseDown}
                onClick={onSelectAll ? (e) => { e.stopPropagation(); onSelectAll(); } : undefined}
            >
                <rect x={-pillWidth / 2} y={-8} width={pillWidth} height={16} rx={8} />
                <text x={0} y={0.5} textAnchor="middle" dominantBaseline="central">{count}</text>
            </g>
        </g>
    );
}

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
        prev.kind === next.kind &&
        prev.open === next.open &&
        prev.ropeKey === next.ropeKey &&
        prev.temp === next.temp &&
        prev.lifted === next.lifted &&
        prev.onSelectAll === next.onSelectAll &&
        prev.onSelectWire === next.onSelectWire &&
        prev.onRopeMouseDown === next.onRopeMouseDown &&
        prevSel.length === nextSel.length &&
        prevSel.every((id, i) => id === nextSel[i]) &&
        Math.abs((prev.signalLevel ?? 0) - (next.signalLevel ?? 0)) < 0.01
    );
}

export const CableBundle = memo(CableBundleBase, areEqual);
