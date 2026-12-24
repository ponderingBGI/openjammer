import { formatBarBeat, timebase } from '../../song/time';
import type { Arrangement } from '../../song/types';
import { useEditingContextStore } from '../../store/editingContextStore';
import { tracksOfLanes } from './groupLanes';

/**
 * What of a lane is marked, as the hand finds it: its ends are pulled, and lower
 * down, where a clip is taken too, it comes along (`holdMarked.ts`). Above that
 * the hand marks anew. It is drawn over all lanes at once, by the surface.
 */
export function MarkedPart({ arrangement, trackId, pxPerTick }: { arrangement: Arrangement; trackId: string; pxPerTick: number }) {
    const range = useEditingContextStore((state) => {
        const { timeRange } = state.viewports.arrangement.selection;
        return timeRange && tracksOfLanes(arrangement.tracks, [trackId]).every((id) => timeRange.trackIds.includes(id)) ? timeRange : null;
    });
    if (!range) return null;
    const tb = timebase(arrangement);
    return (
        <div className="arrangement-marked" data-marked={`${range.fromTick}-${range.toTick}`} role="group" aria-label={`${formatBarBeat(tb, range.fromTick)} to ${formatBarBeat(tb, range.toTick)}`} style={{ left: range.fromTick * pxPerTick, width: (range.toTick - range.fromTick) * pxPerTick }}>
            <span className="arrangement-marked__hold" />
            <span className="arrangement-marked__end is-left" data-end="start" />
            <span className="arrangement-marked__end is-right" data-end="end" />
        </div>
    );
}
