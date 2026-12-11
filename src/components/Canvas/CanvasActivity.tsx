/**
 * The canvas behind another surface (the arrangement, the piano roll).
 *
 * A song built on the arrangement is many edits of a large patch, and a
 * canvas no one sees drew itself again for each one. On the core it is
 * hidden in an `<Activity>`: it keeps its state and its place, React draws
 * its changes only when nothing else waits, and its effects are let go
 * until it shows. That is safe there because the core's work lives outside
 * the canvas (the engine, the session, the keys, the hosts in `App`); a
 * face only shows it, and ends what it started when its effects go.
 *
 * On the old engine, nodes do work in their effects that nothing else does
 * for them (a looper saves its takes and notes them for undo through
 * callbacks it gives the engine in an effect), so there the canvas stays
 * as it was: mounted, its effects running.
 */

import { Activity, type ReactNode } from 'react';
import { isCoreMode } from '../../core/coreSwitch';

export function CanvasActivity({ shown, children }: { shown: boolean; children: ReactNode }) {
    if (!isCoreMode()) return children;
    return <Activity mode={shown ? 'visible' : 'hidden'}>{children}</Activity>;
}
