/**
 * Tracks that come in and go out in time: "bring in the drums" waits for the
 * next bar line while the song plays, and the engine lets them be heard, or
 * silences them, with the first note on it. While it stands they do at once.
 */

import { nextLine } from '../core/songGrid';
import { useArrangementStore } from '../store/arrangementStore';
import { partsOf } from './sections';
import { timebase } from './time';
import type { Verb } from './verbs';

const song = () => useArrangementStore.getState();
const trackOf = (id: string) => song().arrangement?.tracks.find((track) => (track.id ?? track.ref) === id);

/** The next bar line from where the song is, or `null` while it stands. */
export function nextBar(): number | null {
    const { arrangement, isPlaying, loopEnabled, currentTick } = song();
    return arrangement && isPlaying ? nextLine(currentTick(), timebase(arrangement), partsOf(arrangement, loopEnabled), true) : null;
}

/** Have these tracks heard or not from the next bar line on, beside what waits already. The tick it is on, or `null` when it is so at once. */
export function bringIn(trackIds: readonly string[], heard: boolean): number | null {
    const there = trackIds.filter((id) => trackOf(id));
    if (!there.length) return null;
    const muted = (ids: readonly string[]) => ids.map((trackId): Verb => ({ kind: 'setTrackMute', trackId, mute: !heard }));
    const atTick = nextBar();
    if (atTick === null) song().apply(muted(there.filter((id) => Boolean(trackOf(id)!.mute) === heard)));
    // As it is already: what waited for it is called off.
    else void song().later(atTick, muted(there));
    return atTick;
}

/** The other way round on the next bar line. Pressed again before it, it stays as it is. */
export function bringInOrOut(trackId: string): void {
    const track = trackOf(trackId);
    if (!track) return;
    const waits = song().comesIn.map(({ tracks }) => tracks[trackId]).find((heard) => typeof heard === 'boolean');
    bringIn([trackId], waits === undefined ? Boolean(track.mute) : !waits);
}
