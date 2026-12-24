/**
 * How loud a track is, as the head of its lane shows it: a lid that lies
 * further right the louder it is, and is pulled along with the head.
 */

import { dbFromGain, gainFromDb, outputStageRefs, TRACK_GAIN_MAX_DB, TRACK_GAIN_MIN_DB } from '../../song/automation';
import { trackIsBound } from '../../song/trackBinding';
import { letGo, movedBySong, turnInSong, valueInSong } from '../../song/turns';
import type { ArrangementTrack } from '../../song/types';
import type { Verb } from '../../song/verbs';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';

/** The most gain there is, at the right end. */
const MOST = gainFromDb(TRACK_GAIN_MAX_DB);
/** A hand this near to 0 dB is on it. */
const HOLDS_PX = 3;
/** What Shift leaves of the hand's way. */
const FINE = 0.1;

/** Where along the head (0 to 1) a gain or a peak lies: its cube root, so that each step sounds about as big as it looks. */
export const placeOfGain = (gain: number) => Math.cbrt(Math.max(0, Math.min(1, gain / MOST)));
export const placeOfDb = (db: number) => placeOfGain(gainFromDb(db));

/** A head's way from silence to its right end, where the gain is `most`. */
export const headWay = (most: number) => ({
    placeOf: (db: number) => Math.cbrt(Math.max(0, Math.min(1, gainFromDb(db) / most))),
    dbAt: (place: number) => Math.round(dbFromGain(most * Math.max(0, Math.min(1, place)) ** 3) * 10) / 10,
});

/** What a hand that pulls along a head of `width` px from `fromX` says on its way from `from` dB: `set` hears each new value once. */
export function pullAlong({ placeOf, dbAt }: ReturnType<typeof headWay>, from: number, width: number, fromX: number, set: (db: number) => void): (event: PointerEvent) => void {
    const middle = placeOf(0);
    let [place, x, now] = [placeOf(from), fromX, from];
    return (event) => {
        place += ((event.clientX - x) / width) * (event.shiftKey ? FINE : 1);
        x = event.clientX;
        const db = !event.shiftKey && Math.abs(place - middle) * width < HOLDS_PX ? 0 : dbAt(place);
        if (db === now) return;
        now = db;
        set(db);
    };
}

/** `-6.2` as a mixer says it. */
export const sayDb = (db: number) => (db <= TRACK_GAIN_MIN_DB ? '−∞ dB' : `${db > 0 ? '+' : db < 0 ? '−' : ''}${Math.abs(db).toFixed(1)} dB`);
export const sayPan = (pan: number) => (Math.abs(pan) < 0.005 ? 'Middle' : `${Math.round(Math.abs(pan) * 100)}% ${pan < 0 ? 'left' : 'right'}`);

const idOf = (track: ArrangementTrack) => track.id ?? track.ref;

/** The tracks a hand on `trackId` moves: all that are chosen when it is one of them, else it alone. */
function together(trackId: string): ArrangementTrack[] {
    const { arrangement } = useArrangementStore.getState();
    const chosen = useEditingContextStore.getState().viewports.arrangement.selection.trackIds;
    const moved = chosen.includes(trackId) ? chosen : [trackId];
    return (arrangement?.tracks ?? []).filter((track) => moved.includes(idOf(track)) && trackIsBound(arrangement!, track));
}

/** The others keep their distance from the one in the hand, and are silent when it is. */
function levelled(tracks: readonly ArrangementTrack[], trackId: string, db: number): Verb[] {
    const by = db - (tracks.find((track) => idOf(track) === trackId)?.gainDb ?? 0);
    return tracks.map((track) => ({
        kind: 'setTrackGain',
        trackId: idOf(track),
        gainDb: idOf(track) === trackId || db <= TRACK_GAIN_MIN_DB ? db : Math.max(TRACK_GAIN_MIN_DB, Math.min(TRACK_GAIN_MAX_DB, (track.gainDb ?? 0) + by)),
    }));
}

/** The dial of a track's level or pan, where the song moves it: a hand on it writes into the song then (`song/turns.ts`). */
function inSong(trackId: string, dial: 'gain' | 'pan' = 'gain'): string | undefined {
    const track = useArrangementStore.getState().arrangement?.tracks.find((item) => idOf(item) === trackId);
    const ref = track && outputStageRefs(track)[dial];
    return ref && movedBySong(ref) ? ref : undefined;
}

/** Say how loud `trackId` is: one step of undo. */
export function setLevel(trackId: string, db: number): void {
    const ref = inSong(trackId);
    if (ref) return void turnInSong(ref, db);
    useArrangementStore.getState().apply(levelled(together(trackId), trackId, db));
}

/** Turn `trackId`, and no other, up by so much: one step of undo. */
export function turnUp(trackId: string, by: number): void {
    const { arrangement, apply } = useArrangementStore.getState();
    const ref = inSong(trackId);
    const from = (ref ? valueInSong(ref) : undefined) ?? arrangement?.tracks.find((track) => idOf(track) === trackId)?.gainDb ?? 0;
    const gainDb = Math.max(TRACK_GAIN_MIN_DB, Math.min(TRACK_GAIN_MAX_DB, from + by));
    if (ref) turnInSong(ref, gainDb);
    else apply({ kind: 'setTrackGain', trackId, gainDb });
}

/** Where `trackId` is heard from: -1 left, 1 right. */
export function panOf(trackId: string): number {
    const ref = inSong(trackId, 'pan');
    return (ref ? valueInSong(ref) : undefined) ?? useArrangementStore.getState().arrangement?.tracks.find((track) => idOf(track) === trackId)?.pan ?? 0;
}

/** Say where `trackIds` are heard from: one step of undo. */
export function setPan(trackIds: readonly string[], pan: number): void {
    const own = trackIds.filter((trackId) => {
        const ref = inSong(trackId, 'pan');
        if (ref) turnInSong(ref, pan);
        return !ref;
    });
    if (own.length) useArrangementStore.getState().apply(own.map((trackId) => ({ kind: 'setTrackPan', trackId, pan })));
}

/** The lid of `trackId` in a hand, on a head of `width` px: one step of undo however far it goes. */
export function holdLevel(trackId: string, width: number, fromX: number): { move: (event: PointerEvent) => void; end: (kept: boolean) => void } {
    const { beginGesture, previewGesture, commitGesture, abortGesture } = useArrangementStore.getState();
    const ref = inSong(trackId);
    const tracks = together(trackId);
    const from = (ref ? valueInSong(ref) : undefined) ?? tracks.find((track) => idOf(track) === trackId)?.gainDb ?? 0;
    if (!ref) beginGesture('Adjust track gain');
    return {
        move: pullAlong(headWay(MOST), from, width, fromX, (db) => (ref ? turnInSong(ref, db) : previewGesture(levelled(tracks, trackId, db)))),
        end: (kept) => (ref ? letGo(kept) : kept ? commitGesture() : abortGesture()),
    };
}
