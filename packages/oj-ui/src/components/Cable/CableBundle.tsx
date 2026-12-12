import { memo } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent } from 'react';
import { cablePath } from './cablePath';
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
    /** A button went down on the rope: the start of a drag, or of a click. */
    onRopeMouseDown?: (event: ReactMouseEvent<SVGPathElement>) => void;
    /** Marks the rope's `<g>` for the canvas and tests. */
    ropeKey?: string;
    /** In hand, from a bundle handle or a rope being moved: dashed, and nothing to click. */
    temp?: boolean;
}

/** How far past the outermost socket the strands meet the rope. */
const JOIN = 26;

const mean = (points: readonly CablePoint[], axis: 'x' | 'y') => points.reduce((sum, p) => sum + p[axis], 0) / points.length;

/** Where a bundle's rope runs, its strands meet it, and its count sits. */
export function bundleGeometry(wires: readonly CableBundleWire[]) {
    const starts = wires.map((w) => w.start);
    const ends = wires.map((w) => w.end);
    const ropeStart = { x: Math.max(...starts.map((p) => p.x)) + JOIN, y: mean(starts, 'y') };
    const ropeEnd = { x: Math.min(...ends.map((p) => p.x)) - JOIN, y: mean(ends, 'y') };
    // The bézier's own middle (t = 1/2), so the count sits on the rope at any slope.
    const offset = Math.min(Math.abs(ropeEnd.x - ropeStart.x) / 2, 100);
    const middle = {
        x: (ropeStart.x + 3 * (ropeStart.x + offset) + 3 * (ropeEnd.x - offset) + ropeEnd.x) / 8,
        y: (ropeStart.y + 3 * ropeStart.y + 3 * ropeEnd.y + ropeEnd.y) / 8,
    };
    return { ropeStart, ropeEnd, middle };
}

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
}: CableBundleProps) {
    const chosen = new Set(selectedIds);
    const all = wires.length > 0 && wires.every((w) => chosen.has(w.id));
    const some = wires.some((w) => chosen.has(w.id));
    const { ropeStart, ropeEnd, middle } = bundleGeometry(wires);
    const rope = cablePath(ropeStart, ropeEnd);
    const signal = Math.max(0, Math.min(1, signalLevel));
    const style = { '--oj-cable-signal': signal.toFixed(3) } as CSSProperties;
    const count = String(wires.length);
    const pillWidth = 10 + count.length * 7;
    const states = [open || some ? 'is-open' : '', all ? 'is-selected' : '', signal === 0 ? 'is-quiet' : '', temp ? 'is-temp' : ''].filter(Boolean);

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
                {wires.map((w) => (
                    <path key={`s${w.id}`} d={cablePath(w.start, ropeStart)} className={`oj-cable oj-cable--${kind} oj-bundle__strand`} style={style} />
                ))}
                {wires.map((w) => (
                    <path key={`e${w.id}`} d={cablePath(ropeEnd, w.end)} className={`oj-cable oj-cable--${kind} oj-bundle__strand`} style={style} />
                ))}
                <path d={rope} className={`oj-cable oj-cable--${kind} is-bundled oj-bundle__body${all ? ' is-selected' : ''}${temp ? ' is-temp' : ''}`} style={style} />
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
            {/* The count, on the rope: a tinted pill with a number, no dot. */}
            <g className="oj-bundle__count" transform={`translate(${middle.x} ${middle.y})`} aria-hidden="true">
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
        prev.onSelectAll === next.onSelectAll &&
        prev.onSelectWire === next.onSelectWire &&
        prev.onRopeMouseDown === next.onRopeMouseDown &&
        prevSel.length === nextSel.length &&
        prevSel.every((id, i) => id === nextSel[i]) &&
        Math.abs((prev.signalLevel ?? 0) - (next.signalLevel ?? 0)) < 0.01
    );
}

export const CableBundle = memo(CableBundleBase, areEqual);
