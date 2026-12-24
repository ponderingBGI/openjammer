/** The cables of the canvas: `Cable` and `CableBundle`, hung and driven by `cableMotion.ts`. */

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { bundleGeometry, Cable, CableBundle, type CableBundleProps, type CableHandle, type CablePoint, type CableProps } from '@openjammer/oj-ui';
import { Spring } from '../../motion/spring';
import { useCanvasStore } from '../../store/canvasStore';
import { CableMotion } from './cableMotion';
import type { CableFeed } from './cableSignal';

const NONE: readonly CableFeed[] = [];

/** How far beside the screen a cable still counts as in sight: it swings, and hangs below its ends. */
const BESIDE = 80;

/** Whether the canvas shows a cable between these. A canvas that moves only draws those again that come or go. */
const useInSight = (start: CablePoint, end: CablePoint): boolean => useCanvasStore(({ pan, zoom, canvasRect: { width, height } }) => {
    const seen = (from: number, to: number, by: number, size: number) => Math.max(from, to) * zoom + by >= -BESIDE && Math.min(from, to) * zoom + by <= size + BESIDE;
    return seen(start.x, end.x, pan.x, width) && seen(start.y, end.y, pan.y, height);
});

function useCableMotion(start: CablePoint, end: CablePoint, feeds: readonly CableFeed[], way?: readonly CablePoint[]): RefObject<CableHandle | null> {
    const cable = useRef<CableHandle>(null);
    const motion = useRef<CableMotion | null>(null);
    const inSight = useInSight(start, end);
    useLayoutEffect(() => {
        const made = new CableMotion((look) => cable.current?.draw(look));
        motion.current = made;
        return () => made.leave();
    }, []);
    // Told of every render, before it is painted: it takes a render that changed nothing for what it is.
    useLayoutEffect(() => {
        motion.current?.follow(inSight ? feeds : NONE);
        motion.current?.to(start, end, inSight, way);
    });
    return cable;
}

interface Carries {
    /** The outputs whose signals it carries. Out of sight it asks for none of them, and hangs still. */
    feeds?: readonly CableFeed[];
}

export function LiveCable({ feeds = NONE, ...cable }: Omit<CableProps, 'ref'> & Carries) {
    return <Cable ref={useCableMotion(cable.start, cable.end, feeds, cable.way)} {...cable} />;
}

export function LiveBundle({ feeds = NONE, ...bundle }: CableBundleProps & Carries) {
    const { ropeStart, ropeEnd } = bundleGeometry(bundle.wires);
    return <CableBundle ref={useCableMotion(ropeStart, ropeEnd, feeds, bundle.way)} {...bundle} />;
}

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
