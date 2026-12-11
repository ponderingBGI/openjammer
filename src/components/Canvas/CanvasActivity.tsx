/**
 * The canvas behind another surface (the arrangement, the piano roll).
 *
 * A song built on the arrangement is many edits of a large patch, and a
 * canvas no one sees drew itself again for each one. It is hidden in an
 * `<Activity>`: it keeps its state and its place, React draws its changes
 * only when nothing else waits, and its effects are let go until it shows.
 * That is safe because the core's work lives outside the canvas (the engine,
 * the session, the keys, the hosts in `App`); a face only shows it, and ends
 * what it started when its effects go.
 */

import { Activity, type ReactNode } from 'react';

export function CanvasActivity({ shown, children }: { shown: boolean; children: ReactNode }) {
    return <Activity mode={shown ? 'visible' : 'hidden'}>{children}</Activity>;
}
