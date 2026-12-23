import { forwardRef, memo, useImperativeHandle, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent, SVGProps } from 'react';
import { cablePath } from './cablePath';
import type { CablePoint } from './cablePath';
import { drawCable } from './cableLook';
import type { CableHandle } from './cableLook';
import './Cable.css';

export type CableKind = 'audio' | 'control' | 'universal';

export interface CableProps
    extends Omit<SVGProps<SVGPathElement>, 'd' | 'onSelect' | 'start' | 'end' | 'ref'> {
    /** Where the cable leaves the source socket (canvas coords). */
    start: CablePoint;
    /** Where the cable enters the target socket (canvas coords). */
    end: CablePoint;
    /** What travels the cable: `audio` (teal), `control` (grey), `universal`
     *  (violet). Stroke color follows the type — Port-Color-Is-Meaning. */
    kind: CableKind;
    /** Selected — full opacity, a pixel wider, and an accent halo. */
    selected?: boolean;
    /** This cable stands in for several wired together — drawn heavier. */
    bundled?: boolean;
    /** How many connections the bundle represents (for the hover `<title>`). */
    bundleCount?: number;
    /** Held in a hand, or reaching for a socket: nothing to click. */
    temp?: boolean;
    /** Click the stroke to select the connection. */
    onSelect?: () => void;
    /** A press on it: the canvas takes the cable in hand from here. */
    onTake?: (event: ReactMouseEvent) => void;
}

/**
 * A connection cable between two sockets: an SVG `<g>` holding a fat invisible
 * hit path, the glow, and the visible wire. The wire is `pointer-events: none`
 * and the hit path is 14px wide, so a 2.5px quiet cable is still clickable at
 * any zoom without either path stealing the canvas underneath.
 *
 * It renders at rest. What it carries and how it swings are drawn through its
 * {@link CableHandle}.
 */
const CableBase = forwardRef<CableHandle, CableProps>(function Cable({
    start,
    end,
    kind,
    selected = false,
    bundled = false,
    bundleCount = 0,
    temp = false,
    onSelect,
    onTake,
    className,
    ...rest
}, ref) {
    const group = useRef<SVGGElement>(null);
    const hit = useRef<SVGPathElement>(null);
    const glow = useRef<SVGPathElement>(null);
    const wire = useRef<SVGPathElement>(null);
    useImperativeHandle(ref, () => ({ draw: (look) => drawCable(look, group.current, hit.current, glow.current, wire.current) }), []);

    const states = [
        selected && 'is-selected',
        bundled && 'is-bundled',
        temp && 'is-temp',
    ].filter(Boolean) as string[];

    const d = cablePath(start, end);
    const handleSelect = onSelect
        ? (e: ReactMouseEvent<SVGPathElement>) => {
              e.stopPropagation();
              onSelect();
          }
        : undefined;

    return (
        <g ref={group} className={['oj-cable-group', ...states].join(' ')}>
            {/* The click target, under the wire and invisible (UI-022). */}
            <path ref={hit} d={d} className="oj-cable__hit" onMouseDown={onTake} onClick={handleSelect} />
            <path ref={glow} d={d} className={`oj-cable__glow oj-cable--${kind}`} />
            <path ref={wire} d={d} className={['oj-cable', `oj-cable--${kind}`, ...states, className].filter(Boolean).join(' ')} {...rest} />
            {bundled && bundleCount > 1 && (
                <title>{`Bundle (${bundleCount} connections)`}</title>
            )}
        </g>
    );
});

/** Skip the render when nothing drawn changed: the canvas makes new points on every pass. */
function areEqual(prev: CableProps, next: CableProps): boolean {
    return (
        prev.start.x === next.start.x &&
        prev.start.y === next.start.y &&
        prev.end.x === next.end.x &&
        prev.end.y === next.end.y &&
        prev.kind === next.kind &&
        prev.selected === next.selected &&
        prev.bundled === next.bundled &&
        prev.bundleCount === next.bundleCount &&
        prev.temp === next.temp &&
        prev.onSelect === next.onSelect &&
        prev.onTake === next.onTake &&
        prev.className === next.className
    );
}

export const Cable = memo(CableBase, areEqual);
