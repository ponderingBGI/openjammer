/**
 * Tracks for clips that are let go below them all. Each sounds as the one its
 * clips come from: notes bring a copy of the instrument as it is set now, and
 * it is heard behind the same effects, as loud and as far to a side.
 */

import { newTints } from '../components/Arrangement/trackTint';
import type { Arrangement, ArrangementTrack } from '../song/types';
import { useCoreRuntime } from './coreRuntime';

/** What `track` plays its notes on, as the patch writes one. */
function voiceOf(song: Arrangement, track: ArrangementTrack): string | undefined {
    const node = useCoreRuntime.getState().binding?.session.patch.nodes.get(track.ref);
    const notes = track.clips.some((clip) => song.sources?.[clip.sourceId]?.kind === 'midi');
    return node && notes ? [node.kind, ...[...node.sets].map(([input, value]) => `${input}=${value}`)].join(' ') : undefined;
}

/** A new track beside each of `tracks`, in their order. */
export function tracksLike(song: Arrangement, tracks: readonly ArrangementTrack[], mintId: (prefix: string) => string): ArrangementTrack[] {
    const tints = newTints(song.tracks, tracks.length);
    return tracks.map((track, at) => {
        const id = mintId('track');
        const voice = voiceOf(song, track);
        return {
            id, ref: id, name: track.name, color: tints[at], clips: [], beside: track.id ?? track.ref,
            ...(voice === undefined ? {} : { voice }), ...(track.gainDb ? { gainDb: track.gainDb } : {}), ...(track.pan ? { pan: track.pan } : {}),
        };
    });
}
