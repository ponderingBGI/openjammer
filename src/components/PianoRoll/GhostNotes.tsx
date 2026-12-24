/** What the other tracks play while this clip sounds: faint, behind its own notes, in their own colours. Drums are left out, since their rows are no pitches. */

import { memo, useMemo } from 'react';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { heardOf, roundsOf } from '../../song/rounds';
import type { PitchRange } from '../../store/trackLaneViewStore';
import { trackTint } from '../Arrangement/trackTint';
import { playsDrums } from './songKey';

interface Heard { tick: number; endTick: number; pitch: number }

/** What a track plays, kept as long as nothing on it changes: a hand that edits another one draws these again and again. */
const known = new WeakMap<ArrangementTrack, { sources: readonly unknown[]; heard: Heard[] }>();

function heardOn(arrangement: Arrangement, track: ArrangementTrack): Heard[] {
    const sources = track.clips.map((clip) => arrangement.sources?.[clip.sourceId]);
    const was = known.get(track);
    if (was?.sources.every((source, index) => source === sources[index])) return was.heard;
    const heard = track.clips.flatMap((clip, index) => {
        const source = sources[index];
        if (clip.mute || source?.kind !== 'midi' || playsDrums(arrangement, track, source.notes)) return [];
        const rounds = roundsOf(clip);
        return source.notes.flatMap((note) => heardOf(note, clip, rounds).map(({ tick, endTick }) => ({ tick, endTick, pitch: note.pitch })));
    });
    known.set(track, { sources, heard });
    return heard;
}

export const GhostNotes = memo(function GhostNotes({ arrangement, trackId, fromTick, toTick, originTick, pxPerTick, row, pitches }: {
    arrangement: Arrangement;
    /** The track one is in: its own notes are no ghosts. */
    trackId: string;
    /** What is in sight. */
    fromTick: number;
    toTick: number;
    /** The tick at the left edge. */
    originTick: number;
    pxPerTick: number;
    row: number;
    pitches: PitchRange;
}) {
    const parts = useMemo(() => arrangement.tracks.flatMap((track) => {
        const heard = (track.id ?? track.ref) === trackId || track.mute ? [] : heardOn(arrangement, track);
        return heard.length ? [{ id: track.id ?? track.ref, tint: trackTint(track), heard }] : [];
    }), [arrangement, trackId]);
    return (
        <svg className="piano-roll__ghosts" aria-hidden="true">
            {parts.map(({ id, tint, heard }) => (
                <path key={id} data-ghosts-of={id} fill={tint} d={heard.filter((note) => note.tick < toTick && note.endTick > fromTick && note.pitch > pitches.lo - 1 && note.pitch < pitches.hi + 1)
                    .map((note) => `M${((note.tick - originTick) * pxPerTick).toFixed(1)} ${((pitches.hi - note.pitch) * row + 0.5).toFixed(1)}h${Math.max(2, (note.endTick - note.tick) * pxPerTick - 1).toFixed(1)}v${Math.max(1, row - 1).toFixed(1)}H${((note.tick - originTick) * pxPerTick).toFixed(1)}z`).join('')} />
            ))}
        </svg>
    );
});
