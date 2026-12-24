/**
 * Tracks that come in and go out in time: "bring in the drums" waits for the
 * next bar line while the song plays, and the engine lets them be heard, or
 * silences them, with the first note on it. While it stands they do at once.
 */

import { nextLine } from '../core/songGrid';
import { useArrangementStore, type ComesIn } from '../store/arrangementStore';
import { partsOf } from './sections';
import { timebase } from './time';

const song = () => useArrangementStore.getState();
const trackOf = (id: string) => song().arrangement?.tracks.find((track) => (track.id ?? track.ref) === id);

/** Have these tracks heard or not from the next bar line on, beside what waits already. The tick it is on, or `null` when it is so at once. */
export function bringIn(trackIds: readonly string[], heard: boolean): number | null {
    const { arrangement, isPlaying, loopEnabled, currentTick, comesIn, cue, apply } = song();
    const there = trackIds.filter((id) => trackOf(id));
    if (!arrangement || !there.length) return null;
    if (!isPlaying) {
        apply(there.filter((id) => Boolean(trackOf(id)!.mute) === heard).map((trackId) => ({ kind: 'setTrackMute', trackId, mute: !heard })));
        return null;
    }
    const tracks: Record<string, boolean> = { ...comesIn?.tracks };
    for (const id of there) {
        // As it is already: what waited for it is called off.
        if (Boolean(trackOf(id)!.mute) === heard) tracks[id] = heard;
        else delete tracks[id];
    }
    const atTick = nextLine(currentTick(), timebase(arrangement), partsOf(arrangement, loopEnabled), true);
    const next: ComesIn | null = Object.keys(tracks).length ? { atTick, tracks } : null;
    cue(next);
    return next && atTick;
}

/** The other way round on the next bar line. Pressed again before it, it stays as it is. */
export function bringInOrOut(trackId: string): void {
    const track = trackOf(trackId);
    if (!track) return;
    const waits = song().comesIn?.tracks[trackId];
    bringIn([trackId], waits === undefined ? Boolean(track.mute) : !waits);
}
