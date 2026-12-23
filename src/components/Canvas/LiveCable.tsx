/** The cables of the canvas: `Cable` and `CableBundle`, hung and driven by `cableMotion.ts`. */

import { useLayoutEffect, useRef, type RefObject } from 'react';
import { bundleGeometry, Cable, CableBundle, type CableBundleProps, type CableHandle, type CablePoint, type CableProps } from '@openjammer/oj-ui';
import { CableMotion } from './cableMotion';
import type { CableFeed } from './cableSignal';

const NONE: readonly CableFeed[] = [];

function useCableMotion(start: CablePoint, end: CablePoint, feeds: readonly CableFeed[]): RefObject<CableHandle | null> {
    const cable = useRef<CableHandle>(null);
    const motion = useRef<CableMotion | null>(null);
    useLayoutEffect(() => {
        const made = new CableMotion((look) => cable.current?.draw(look));
        motion.current = made;
        return () => made.leave();
    }, []);
    // Told of every render, before it is painted: it takes a render that changed nothing for what it is.
    useLayoutEffect(() => {
        motion.current?.follow(feeds);
        motion.current?.to(start, end);
    });
    return cable;
}

interface Carries {
    /** The outputs whose signals it carries; none when it is out of sight. */
    feeds?: readonly CableFeed[];
}

export function LiveCable({ feeds = NONE, ...cable }: Omit<CableProps, 'ref'> & Carries) {
    return <Cable ref={useCableMotion(cable.start, cable.end, feeds)} {...cable} />;
}

export function LiveBundle({ feeds = NONE, ...bundle }: CableBundleProps & Carries) {
    const { ropeStart, ropeEnd } = bundleGeometry(bundle.wires);
    return <CableBundle ref={useCableMotion(ropeStart, ropeEnd, feeds)} {...bundle} />;
}
