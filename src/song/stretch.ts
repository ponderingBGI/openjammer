/**
 * A stretch of time in some of the tracks, and what a hand does with it: put it
 * down again behind itself, pull it somewhere else, or silence it.
 */

import { captureCutBuffer } from '../store/clipboardStore';
import { emptySelection, type ObjectSelection } from '../store/editingContextStore';
import { levelledPart } from './envelope';
import { insertTime, deleteRange, pasteCutBuffer, splitRange, wholeSong } from './ops';
import { hearsOthers } from './groups';
import type { Arrangement } from './types';
import { applyVerbs, type Verb } from './verbs';

export type Stretch = NonNullable<ObjectSelection['timeRange']>;
type Mint = (prefix: string) => string;

const idOf = (track: Arrangement['tracks'][number]) => track.id ?? track.ref;
const taken = (song: Arrangement, stretch: Stretch) => captureCutBuffer(song, { ...emptySelection(), timeRange: stretch });
const tracksFrom = (song: Arrangement, id: string) => song.tracks.slice(song.tracks.findIndex((track) => idOf(track) === id)).map(idOf);

/** The stretch, moved `by` ticks. */
export const movedBy = (stretch: Stretch, by: number): Stretch => ({ ...stretch, fromTick: stretch.fromTick + by, toTick: stretch.toTick + by });

/**
 * The same once more, right behind it. Where the stretch goes through all that
 * sounds it is a part of the song, and the song opens up for it; a stretch of some
 * tracks takes the place of what they play there, so that they stay with the rest.
 */
export function again(song: Arrangement, stretch: Stretch, mint: Mint): Verb[] {
    const buffer = taken(song, stretch);
    if (!buffer?.stretch) return [];
    const { toTick, fromTick, trackIds } = stretch;
    const opened = wholeSong(song, trackIds) ? insertTime(song, toTick, toTick - fromTick).verbs : [];
    const { next } = applyVerbs(song, opened);
    return [...opened, ...pasteCutBuffer(next, buffer, { atTick: toTick, targetTrackIds: tracksFrom(song, buffer.stretch.firstTrackId), spaced: true, mint }).verbs];
}

/** The stretch taken from where it is, or a `copy` of it, and put down `by` ticks from there and `lanes` tracks further down. */
export function carried(song: Arrangement, stretch: Stretch, by: number, lanes: number, copy: boolean, mint: Mint): Verb[] {
    const buffer = taken(song, stretch);
    if (!buffer?.stretch || (!by && !lanes)) return [];
    const { fromTick, toTick, trackIds } = stretch;
    const gone = copy ? [] : deleteRange(song, fromTick, toTick, trackIds, mint).verbs;
    const { next } = applyVerbs(song, gone);
    const first = song.tracks.findIndex((track) => idOf(track) === buffer.stretch!.firstTrackId) + lanes;
    return [...gone, ...pasteCutBuffer(next, buffer, { atTick: fromTick + by, targetTrackIds: song.tracks.slice(first).map(idOf), spaced: true, mint }).verbs];
}

/** The tracks the stretch would go through, `lanes` further down: none where the song has no such track, or one that plays the sound of others stands there. */
export function lanesDown(song: Arrangement, { trackIds }: Stretch, lanes: number): string[] | undefined {
    const order = song.tracks.map(idOf);
    const there = trackIds.map((id) => order[order.indexOf(id) + lanes]);
    return there.every((id): id is string => id !== undefined && !hearsOthers(song.tracks, id)) ? there : undefined;
}

/** The clips that lie in the stretch, cut out at its edges. */
function cutOut(song: Arrangement, { fromTick, toTick, trackIds }: Stretch, mint: Mint) {
    const { verbs } = splitRange(song, fromTick, toTick, trackIds, mint);
    const { next } = applyVerbs(song, verbs);
    const clips = next.tracks.filter((track) => trackIds.includes(idOf(track))).flatMap((track) => track.clips).filter((clip) => clip.startTick >= fromTick && clip.startTick + clip.lengthTick <= toTick);
    return { verbs, clips };
}

/** Whether nothing in the stretch is heard, though something lies there. */
export function isSilenced(song: Arrangement, { fromTick, toTick, trackIds }: Stretch): boolean {
    const clips = song.tracks.filter((track) => trackIds.includes(idOf(track))).flatMap((track) => track.clips).filter((clip) => clip.startTick < toTick && clip.startTick + clip.lengthTick > fromTick);
    return clips.length > 0 && clips.every((clip) => clip.mute);
}

/** Silence what plays in the stretch, or let it be heard again. */
export function silenced(song: Arrangement, stretch: Stretch, mint: Mint): Verb[] {
    const mute = !isSilenced(song, stretch);
    const { verbs, clips } = cutOut(song, stretch, mint);
    return [...verbs, ...clips.flatMap((clip): Verb[] => (clip.id && Boolean(clip.mute) !== mute ? [{ kind: 'setClipMute', clipId: clip.id, mute }] : []))];
}

/** What plays in the stretch, as loud as `gainOf` says of the gain it has now. The rest of each clip stays as it is, and in one piece. */
export function levelled(song: Arrangement, { fromTick, toTick, trackIds }: Stretch, gainOf: (gain: number) => number): Verb[] {
    return song.tracks.filter((track) => trackIds.includes(idOf(track))).flatMap((track) => track.clips)
        .filter((clip) => clip.id && !clip.locked && clip.startTick < toTick && clip.startTick + clip.lengthTick > fromTick)
        .flatMap((clip) => levelledPart(song, clip, fromTick, toTick, gainOf));
}
