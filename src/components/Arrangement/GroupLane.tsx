import { memo, useMemo } from 'react';
import type { Arrangement } from '../../song/types';
import { isGroup, membersOf } from '../../song/groups';
import { trackTint } from './trackTint';

/** The room above and below the tracks, and between two of them. */
const EDGE = 8;
const GAP = 2;

/** What plays in a group, all of its tracks small, one under the other: the song's shape, with the group folded or not. */
export const GroupLane = memo(function GroupLane({ arrangement, groupId, pxPerTick, visibleStartTick, visibleEndTick, laneHeight, folded }: {
    arrangement: Arrangement;
    groupId: string;
    pxPerTick: number;
    visibleStartTick: number;
    visibleEndTick: number;
    laneHeight: number;
    folded: number;
}) {
    const { tracks } = arrangement;
    const rows = useMemo(() => membersOf(tracks, groupId).filter((track) => !isGroup(tracks, track.id ?? track.ref)), [tracks, groupId]);
    const step = Math.min(16, (laneHeight - 2 * EDGE) / Math.max(1, rows.length));
    const height = Math.max(1, step - (step > 2 * GAP ? GAP : 0));
    const top = (laneHeight - step * rows.length) / 2;
    return (
        <div className="arrangement-group" aria-hidden="true" style={{ opacity: 0.45 + 0.55 * folded }}>
            {rows.map((track, row) => track.clips.map((clip, at) => (clip.startTick + clip.lengthTick < visibleStartTick || clip.startTick > visibleEndTick ? null : (
                <span
                    key={clip.id ?? `${track.id}:${at}`} className={track.mute || clip.mute ? 'is-muted' : undefined}
                    style={{ left: clip.startTick * pxPerTick, width: Math.max(2, clip.lengthTick * pxPerTick - 1), top: top + row * step, height, background: trackTint(track) }}
                />
            ))))}
        </div>
    );
});
