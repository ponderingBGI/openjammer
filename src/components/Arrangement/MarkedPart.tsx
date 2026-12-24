import { swellAt } from '../../song/envelope';
import { formatBarBeat, timebase } from '../../song/time';
import { clipName } from '../../song/clipName';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { useEditingContextStore } from '../../store/editingContextStore';
import { gainHeight } from './clipShape';
import { clipStands, type Share } from './geometry';
import { tracksOfLanes } from './groupLanes';
import { LevelLine } from './LevelLine';

/** Less than that of a clip is no line to take hold of. */
const LEAST_LINE_PX = 24;

/**
 * What of a lane is marked, as the hand finds it: its ends are pulled, and lower
 * down, where a clip is taken too, it comes along (`holdMarked.ts`). Above that
 * the hand marks anew. The line of a clip's level is here a line of its own, for
 * what is marked. The mark is drawn over all lanes at once, by the surface.
 */
export function MarkedPart({ arrangement, track, pxPerTick, laneHeight, shares, faulted }: {
    arrangement: Arrangement;
    track: ArrangementTrack;
    pxPerTick: number;
    laneHeight: number;
    shares: ReadonlyMap<string | undefined, Share>;
    faulted: boolean;
}) {
    const trackId = track.id ?? track.ref;
    const trackName = track.name ?? track.ref;
    const range = useEditingContextStore((state) => {
        const { timeRange } = state.viewports.arrangement.selection;
        return timeRange && tracksOfLanes(arrangement.tracks, [trackId]).every((id) => timeRange.trackIds.includes(id)) ? timeRange : null;
    });
    if (!range) return null;
    const tb = timebase(arrangement);
    const lines = track.clips.flatMap((clip) => {
        const source = arrangement.sources?.[clip.sourceId];
        const from = Math.max(clip.startTick, range.fromTick);
        const width = (Math.min(clip.startTick + clip.lengthTick, range.toTick) - from) * pxPerTick;
        if (!source || clip.locked || width < LEAST_LINE_PX) return [];
        const { top, height, strip, levelled } = clipStands(clip, clipName(clip, source, trackName) ?? (faulted ? trackName : undefined), laneHeight, pxPerTick, shares.get(clip.id));
        const room = height - strip;
        // Where the line bends it stands as it does in the middle of the part.
        const gain = (clip.gain ?? 1) * swellAt(clip.envelope, from + width / pxPerTick / 2 - clip.startTick);
        return levelled ? [{ from, width, room, gain, top: top + strip + room * (1 - gainHeight(gain)) }] : [];
    });
    return (
        <div className="arrangement-marked" data-marked={`${range.fromTick}-${range.toTick}`} role="group" aria-label={`${formatBarBeat(tb, range.fromTick)} to ${formatBarBeat(tb, range.toTick)}`} style={{ left: range.fromTick * pxPerTick, width: (range.toTick - range.fromTick) * pxPerTick }}>
            <span className="arrangement-marked__hold" />
            {lines.map(({ from, width, room, gain, top }) => (
                <LevelLine key={from} className="arrangement-marked__level" gain={gain} data-gain={gain} data-height={room} style={{ top, left: (from - range.fromTick) * pxPerTick + 10, width: width - 20 }} />
            ))}
            <span className="arrangement-marked__end is-left" data-end="start" />
            <span className="arrangement-marked__end is-right" data-end="end" />
        </div>
    );
}
