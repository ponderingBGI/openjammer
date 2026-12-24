import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { KNOB_ANGLE_SWEEP, KNOB_MIN_ANGLE } from '../Knob/knobMath';
import './Swing.css';

/** Something moves a control by itself, around where the hand has it. */
export interface Swing {
    /** Where it goes, in the control's own values: at either end, and now. */
    ends: readonly [number, number];
    now?: number;
    /** How much of the control's way that is, from -1 to 1: below 0 it goes the other way. */
    depth: number;
    /** How far the end that is pulled goes for a depth of 1, in parts of the control's way. */
    reach: number;
    onDepth: (depth: number) => void;
    /** The hand is off: one step of undo. */
    onDone: () => void;
}

interface SwingProps {
    swing: Swing;
    label: string;
    /** Where a value is on the control, 0 to 1. */
    norm: (value: number) => number;
    /** It is seen and cannot be pulled. */
    disabled?: boolean;
}

/** How near to nothing a pull comes to rest, so that the movement can be stilled. */
const STILL = 0.02;
const KEY_STEP = 0.02;

/** A pull on the band: along the control's own way, `span` pixels long, and it takes the end along. */
function usePull({ depth, reach, onDepth, onDone }: Swing, label: string, disabled: boolean, span: (band: Element) => number, along: (event: PointerEvent) => number) {
    const pulled = useRef<{ pointer: number; at: number; depth: number } | null>(null);
    const set = (next: number) => {
        const to = Math.min(1, Math.max(-1, Math.abs(next) < STILL ? 0 : next));
        if (to !== depth) onDepth(Number(to.toFixed(3)));
    };
    const letGo = () => {
        if (!pulled.current) return;
        pulled.current = null;
        onDone();
    };
    return {
        role: 'slider',
        tabIndex: disabled ? -1 : 0,
        'aria-label': `${label}, movement`,
        'aria-disabled': disabled || undefined,
        'aria-valuemin': -100,
        'aria-valuemax': 100,
        'aria-valuenow': Math.round(depth * 100),
        'aria-valuetext': `${Math.round(depth * 100)}%`,
        onPointerDown: (event: PointerEvent) => {
            if (event.button !== 0 || disabled) return;
            event.stopPropagation();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            pulled.current = { pointer: event.pointerId, at: along(event), depth };
        },
        onPointerMove: (event: PointerEvent) => {
            const from = pulled.current;
            if (from?.pointer !== event.pointerId) return;
            set(from.depth + ((along(event) - from.at) / span(event.currentTarget) / (reach || 1)) * (event.shiftKey ? 0.1 : 1));
        },
        onPointerUp: letGo,
        onPointerCancel: letGo,
        onLostPointerCapture: letGo,
        onKeyDown: (event: KeyboardEvent) => {
            const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
            if (!way || disabled) return;
            event.preventDefault();
            event.stopPropagation();
            set(depth + way * KEY_STEP);
        },
        // A key that is held is one turn, as a pull is.
        onKeyUp: onDone,
        onBlur: onDone,
    } as const;
}

/** Room between the dial and the band around it, and to the edge. */
const GAP = 4;
const EDGE = 8;

/** Around a dial of `size` pixels: a band from one end of the movement to the other. Pull it up for more, down for less. */
export function SwingArc({ swing, label, norm, disabled = false, size, dragRange }: SwingProps & { size: number; dragRange: number }) {
    const pull = usePull(swing, label, disabled, () => dragRange, (event) => -event.clientY);
    const [middle, radius] = [size / 2 + EDGE, size / 2 + GAP];
    const at = (value: number, r: number) => {
        const angle = ((KNOB_MIN_ANGLE + KNOB_ANGLE_SWEEP * norm(value)) * Math.PI) / 180;
        return `${(middle + r * Math.sin(angle)).toFixed(2)} ${(middle - r * Math.cos(angle)).toFixed(2)}`;
    };
    const [low, high] = [...swing.ends].sort((a, b) => a - b) as [number, number];
    const far = norm(high) - norm(low) > 180 / KNOB_ANGLE_SWEEP ? 1 : 0;
    // Pulled to nothing it is a dot, which can be pulled again: an arc from a place to itself is not drawn.
    const [from, to] = [at(low, radius), at(high, radius)];
    const band = from === to ? `M ${from} l 0.01 0` : `M ${from} A ${radius} ${radius} 0 ${far} 1 ${to}`;
    return <span className="oj-swing-arc">
        <svg width={2 * middle} height={2 * middle}>
            <path className="oj-swing__band" d={band} />
            {swing.now !== undefined && <path className="oj-swing__now" d={`M ${at(swing.now, radius - 2)} L ${at(swing.now, radius + 3)}`} />}
            <path className="oj-swing__grip" d={band} {...pull} />
        </svg>
    </span>;
}

/** Under a slider: the same, on a line. */
export function SwingLine({ swing, label, norm, disabled = false }: SwingProps) {
    const pull = usePull(swing, label, disabled, (band) => band.parentElement?.offsetWidth || 1, (event) => event.clientX);
    const [low, high] = swing.ends.map(norm).sort((a, b) => a - b) as [number, number];
    return <span className="oj-swing-line">
        <span className="oj-swing-line__band" style={{ left: `${low * 100}%`, width: `${(high - low) * 100}%` }} {...pull} />
        {swing.now !== undefined && <span className="oj-swing-line__now" style={{ left: `${norm(swing.now) * 100}%` }} />}
    </span>;
}
