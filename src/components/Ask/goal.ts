/**
 * Where a thing in the hand goes when it is let go: on the canvas, into a
 * cable, or on the timeline. An instrument let go anywhere on the timeline has
 * a track of its own there; an effect goes on the lane or the one clip under
 * the hand. What it goes on is chosen while the hand is over it, so it lights
 * up, and what is chosen is where a thing is added.
 */

import { create } from 'zustand';
import { useCoreRuntime } from '../../core/coreRuntime';
import { goesOnAWire } from '../../core/kindActions';
import { effectOf } from '../../core/passes';
import type { Position } from '../../engine/types';
import type { Action } from '../../store/commandRegistry';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { hasATrack } from './commands';

export type Goal =
    | { on: 'canvas' }
    | { on: 'wire'; wire: string }
    | { on: 'track' }
    | { on: 'lane'; trackId: string }
    | { on: 'clip'; clipId: string };

/** An instrument is over the timeline: the place for its track shows. */
export const useTrackAwaited = create<{ awaited: boolean }>(() => ({ awaited: false }));

/** How far off a cable the hand may be, up or down: the card in it hides the cable. */
const NEAR = 24;
/** Finer than the band a cable is pressed on, also with the canvas drawn small. */
const FINE = 4;

/** The sound cable at a place on the screen, the nearest one. */
function cableAt({ x, y }: Position): string | undefined {
    for (let off = 0; off <= NEAR; off += FINE) {
        for (const beside of off ? [y - off, y + off] : [y]) {
            const wire = document.elementFromPoint(x, beside)?.closest('.oj-cable-group')?.querySelector<SVGElement>('[data-wire]')?.dataset.wire;
            if (wire && useGraphStore.getState().connections.get(wire)?.type === 'audio') return wire;
        }
    }
    return undefined;
}

/** Where `action`'s thing would go from this place on the screen; none where it cannot be put. */
export function goalAt(at: Position, action: Action): Goal | undefined {
    const kind = action.kind ? useCoreRuntime.getState().binding?.session.kinds.get(action.kind) : undefined;
    const under = document.elementFromPoint(at.x, at.y);
    if (under?.closest('.arrangement-surface')) {
        if (hasATrack(action)) return { on: 'track' };
        if (!effectOf(kind)) return undefined;
        const clipId = under.closest<HTMLElement>('[data-clip-id]')?.dataset.clipId;
        const trackId = under.closest<HTMLElement>('[data-track-id]')?.dataset.trackId;
        return clipId ? { on: 'clip', clipId } : trackId ? { on: 'lane', trackId } : undefined;
    }
    const wire = kind && goesOnAWire(kind) ? cableAt(at) : undefined;
    if (wire) return { on: 'wire', wire };
    return under?.closest('[data-canvas-surface], .node-canvas') ? { on: 'canvas' } : undefined;
}

const same = (a: Goal | undefined, b: Goal | undefined) => JSON.stringify(a) === JSON.stringify(b);

/** What it goes on is chosen, and what it went on before is not any more. */
export function choose(goal: Goal | undefined, before: Goal | undefined): void {
    if (same(goal, before)) return;
    const { setSelection, clearSelection } = useEditingContextStore.getState();
    if (before?.on === 'lane' || before?.on === 'clip') clearSelection('arrangement');
    if (goal?.on === 'lane') setSelection('arrangement', { trackIds: [goal.trackId] });
    if (goal?.on === 'clip') setSelection('arrangement', { clipIds: [goal.clipId] });
    if (goal?.on === 'wire' || before?.on === 'wire') useGraphStore.setState({ selectedConnectionIds: new Set(goal?.on === 'wire' ? [goal.wire] : []) });
    useTrackAwaited.setState({ awaited: goal?.on === 'track' });
}
