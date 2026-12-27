/** The cables of the canvas: `Cable` and `CableBundle`, hung and driven by `cableMotion.ts`. */

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { bundleGeometry, Cable, CableBundle, sameWay, type CableBundleProps, type CableHandle, type CablePoint, type CableProps } from '@openjammer/oj-ui';
import type { Rope as CoreRope } from '../../core/cables';
import { Spring } from '../../motion/spring';
import { useCanvasStore } from '../../store/canvasStore';
import { CableMotion } from './cableMotion';
import type { CableFeed } from './cableSignal';
import { drawAmongLive, leaveLive, lookAgain, type Drawn } from './liveCables';

const NONE: readonly CableFeed[] = [];

/** How far beside the screen a cable still counts as in sight: it swings, and hangs below its ends. */
const BESIDE = 80;

/** Whether the canvas shows a cable between these, not under the dock. A canvas that moves only draws those again that come or go. */
const useInSight = (start: CablePoint, end: CablePoint): boolean => useCanvasStore(({ pan, zoom, canvasRect: { width, height }, underDock }) => {
    const seen = (from: number, to: number, by: number, size: number) => Math.max(from, to) * zoom + by >= -BESIDE && Math.min(from, to) * zoom + by <= size + BESIDE;
    return seen(start.x, end.x, pan.x, width) && seen(start.y, end.y, pan.y, height - underDock);
});

function useCableMotion(kind: CableProps['kind'], start: CablePoint, end: CablePoint, feeds: readonly CableFeed[], way?: readonly CablePoint[]): RefObject<CableHandle | null> {
    const cable = useRef<CableHandle>(null);
    const motion = useRef<CableMotion | null>(null);
    const inSight = useInSight(start, end);
    useLayoutEffect(() => {
        const drawn: Drawn = { handle: () => cable.current, kind };
        const made = new CableMotion((look, moves) => drawAmongLive(drawn, look, moves));
        motion.current = made;
        return () => {
            made.leave();
            leaveLive(drawn);
        };
    }, [kind]);
    // Told of every render, before it is painted: it takes a render that changed nothing for what it is.
    useLayoutEffect(() => {
        motion.current?.follow(inSight ? feeds : NONE);
        motion.current?.to(start, end, inSight, way);
        // It may be chosen now, or in a hand.
        lookAgain();
    });
    return cable;
}

interface Carries {
    /** The outputs whose signals it carries. Out of sight it asks for none of them, and hangs still. */
    feeds?: readonly CableFeed[];
}

export function LiveCable({ feeds = NONE, ...cable }: Omit<CableProps, 'ref'> & Carries) {
    return <Cable ref={useCableMotion(cable.kind, cable.start, cable.end, feeds, cable.way)} {...cable} />;
}

export function LiveBundle({ feeds = NONE, ...bundle }: CableBundleProps & Carries) {
    const { ropeStart, ropeEnd } = bundleGeometry(bundle.wires);
    return <CableBundle ref={useCableMotion(bundle.kind, ropeStart, ropeEnd, feeds, bundle.way)} {...bundle} />;
}

/** The wires of one cable, from one card to another. */
export type Rope = Pick<CoreRope, 'key' | 'sourceNodeId' | 'type' | 'wires'>;

interface CanvasCableProps extends Carries {
    /** Another one only when its wires are. */
    rope: Rope;
    /** Where each of its wires is drawn; none for a wire that is not there yet. */
    ends: CableBundleProps['wires'];
    way?: readonly CablePoint[];
    /** Those of its wires that are chosen. */
    chosen: readonly string[];
    onSelect: (wires: readonly string[]) => void;
    onTake: (rope: Rope, event: MouseEvent) => void;
}

const sameList = <T,>(was: readonly T[], now: readonly T[], same: (a: T, b: T) => boolean = Object.is) => was.length === now.length && was.every((one, i) => same(one, now[i]!));
const samePoint = (a: CablePoint, b: CablePoint) => a.x === b.x && a.y === b.y;

/** A cable of the canvas. All of them are gone through at each step of a hand, and only those are drawn again that lie another way. */
export const CanvasCable = memo(function CanvasCable({ rope, ends, way, feeds, chosen, onSelect, onTake }: CanvasCableProps) {
    const hands = useMemo(() => ({
        all: () => onSelect(rope.wires.map(({ id }) => id)),
        one: (id: string) => onSelect([id]),
        take: (event: MouseEvent) => onTake(rope, event),
    }), [rope, onSelect, onTake]);
    if (ends.length > 1) return <LiveBundle ropeKey={rope.key} wires={ends} way={way} feeds={feeds} kind={rope.type} selectedIds={[...chosen]} onSelectAll={hands.all} onSelectWire={hands.one} onRopeMouseDown={hands.take} />;
    const [{ id, start, end }] = ends;
    return <LiveCable start={start} end={end} way={way} feeds={feeds} kind={rope.type} selected={chosen.includes(id)} onSelect={() => hands.one(id)} onTake={hands.take} data-wire={id} />;
}, (was, now) => was.rope === now.rope && was.onSelect === now.onSelect && was.onTake === now.onTake
    && sameWay(was.way, now.way)
    && sameList(was.feeds ?? NONE, now.feeds ?? NONE)
    && sameList(was.chosen, now.chosen)
    && sameList(was.ends, now.ends, (a, b) => a.id === b.id && samePoint(a.start, b.start) && samePoint(a.end, b.end)));

/** A cable that was pulled out and let go: its loose end runs back into the output it hangs from, and it is gone. */
export function LooseCable({ start, end, kind, onGone }: Pick<CableProps, 'start' | 'end' | 'kind'> & { onGone: () => void }) {
    const [out, setOut] = useState(1);
    const gone = useRef(onGone);
    useEffect(() => { gone.current = onGone; });
    useEffect(() => {
        const spring = new Spring(1, { response: 0.26, rest: 0.02, onFrame: setOut, onRest: () => gone.current() });
        spring.to(0);
        return () => spring.stop();
    }, []);
    return <LiveCable temp start={start} end={{ x: start.x + (end.x - start.x) * out, y: start.y + (end.y - start.y) * out }} kind={kind} />;
}
