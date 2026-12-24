/**
 * Tracks that come in and go out in time: "bring in the drums" waits for the
 * next bar line while the song plays, and the engine lets them be heard, or
 * silences them, with the first note on it. While it stands they do at once.
 */

import { songEditsSent } from '../core/coreSongQueue';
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

/** The tick something comes on, or `null` when it is so at once, and why the engine will not have it wait. */
interface Comes {
    atTick: number | null;
    refused: Promise<string[]>;
}

/** Have these tracks heard or not from the next bar line on (or from `atTick`), beside what waits already. */
export function bringIn(trackIds: readonly string[], heard: boolean, atTick = nextBar()): Comes {
    const there = trackIds.filter((id) => trackOf(id));
    if (!there.length) return { atTick: null, refused: Promise.resolve([]) };
    const muted = (ids: readonly string[]) => ids.map((trackId): Verb => ({ kind: 'setTrackMute', trackId, mute: !heard }));
    if (atTick === null) song().apply(muted(there.filter((id) => Boolean(trackOf(id)!.mute) === heard)));
    // As it is already: what waited for it is called off.
    return { atTick, refused: atTick === null ? songEditsSent() : song().later(atTick, muted(there)) };
}

/** The other way round on the next bar line. Pressed again before it, it stays as it is. */
export function bringInOrOut(trackId: string): void {
    const track = trackOf(trackId);
    if (!track) return;
    const waits = song().comesIn.find(({ tracks }) => typeof tracks[trackId] === 'boolean');
    if (waits) bringIn([trackId], !waits.tracks[trackId], waits.atTick);
    else bringIn([trackId], Boolean(track.mute));
}
