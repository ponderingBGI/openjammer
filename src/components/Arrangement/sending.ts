/**
 * Effects that tracks share, by hand: put one in, and say how much of each
 * track goes there. While the lane of a shared effect is chosen, the heads of
 * the other tracks show that instead of their levels, and are pulled as they
 * are for those. What a send is in the patch is in `core/sends.ts`.
 */

import { create } from 'zustand';
import { useCoreRuntime } from '../../core/coreRuntime';
import { songId } from '../../core/coreSongNotes';
import { isKeptFree } from '../../core/keptFree';
import { canSend, sendLines, useSends } from '../../core/sends';
import { dbFromGain, gainFromDb, TRACK_GAIN_MIN_DB } from '../../song/automation';
import { chosenTracks } from '../../song/editingActions';
import { groupsOf, isAlone } from '../../song/groups';
import { letGo, movedBySong, turnInSong, valueInSong } from '../../song/turns';
import { trackIsBound } from '../../song/trackBinding';
import type { ArrangementTrack } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { useSongValue } from '../Nodes/useSongValue';
import { headWay, pullAlong } from './laneLevel';
import { newTints } from './trackTint';

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;

/**
 * What can be shared, the one a song wants first: all of it wet, for the dry
 * sound is heard on its own track. The echo comes three sixteenths later, off
 * the beat, where it leaves room for what is played on it.
 */
export const SHARED = [
    { name: 'Reverb', voice: () => 'audio.reverb mix=1 size=0.7' },
    { name: 'Delay', voice: (bpm: number) => `audio.delay mix=1 time=${Math.min(2, Number((45 / bpm).toFixed(4)))} feedback=0.35` },
] as const;

/** The one the button brings next: the first that is not there, and a second reverb once all are. */
export const nextShared = (tracks: readonly ArrangementTrack[]) => SHARED.find(({ name }) => !tracks.some((track) => track.shared && track.name === name)) ?? SHARED[0];

/** How tall the lane of a shared effect begins, in px. */
export const SHARED_HEIGHT = 40;

/**
 * Give the song an effect that tracks share, on a lane under the others: heard
 * at once with a little of the tracks that are chosen, or of all. Its lane is
 * chosen then, so that how much of each goes there is there to pull.
 */
export function share({ name, voice }: (typeof SHARED)[number]): void {
    const { arrangement, apply, mintId } = useArrangementStore.getState();
    if (!arrangement) return;
    const { tracks } = arrangement;
    const chosen = chosenTracks().map(idOf);
    const from = (chosen.length ? chosen : tracks.map(idOf).filter((id) => !groupsOf(tracks, id).length))
        .filter((id) => !isAlone(tracks, id) && trackIsBound(arrangement, tracks.find((track) => idOf(track) === id)!));
    const id = mintId('track');
    const [color] = newTints(tracks, 1);
    // It holds no clips, so its lane needs no more room than its name.
    useTrackLaneViewStore.getState().setLaneHeight(id, SHARED_HEIGHT);
    apply({ kind: 'addTrack', index: tracks.length, track: { id, name, ref: id, ...(color ? { color } : {}), shared: true, voice: voice(arrangement.tempoBpm), hears: from, clips: [] } });
    useEditingContextStore.getState().setSelection('arrangement', { trackIds: [id] });
}

/** What a hand has the send of a track at, before the engine says so. */
const useHeld = create<{ track: string; to: string; amount: number } | null>(() => null);

/** The shared effect whose lane is chosen, and no other with it. */
function useChosenShared(): ArrangementTrack | undefined {
    const [only, ...more] = useEditingContextStore((state) => state.viewports.arrangement.selection.trackIds);
    const tracks = useArrangementStore((state) => state.arrangement?.tracks);
    return only !== undefined && !more.length ? tracks?.find((track) => track.shared && idOf(track) === only) : undefined;
}

/** How much of a track goes to the shared effect whose lane is chosen. */
export interface Sending {
    to: ArrangementTrack;
    /** In dB, -60 for nothing. */
    db: number;
    /** Something else than a hand turns it. */
    driven: boolean;
}

const dbOf = (amount: number) => (amount <= gainFromDb(TRACK_GAIN_MIN_DB) ? TRACK_GAIN_MIN_DB : Math.round(dbFromGain(amount) * 10) / 10);
const amountOf = (db: number) => (db <= TRACK_GAIN_MIN_DB ? 0 : Math.min(1, Number(gainFromDb(db).toPrecision(4))));

/** {@link Sending} of the track `trackId`, or null while its head shows its level. */
export function useSending(trackId: string): Sending | null {
    const to = useChosenShared();
    const [node, into] = [songId(trackId), to && songId(idOf(to))];
    const [send] = useSends((state) => (into === undefined ? undefined : state.get(into)?.get(node))) ?? [];
    const held = useHeld((state) => (state?.track === node && state.to === into ? state.amount : undefined));
    const sung = useSongValue(send ? `${send.node}.amount` : null);
    const can = useCoreRuntime((state) => into !== undefined && Boolean(state.binding && canSend(state.binding.session.patch, node, into)));
    if (!to || (!send && !can)) return null;
    return { to, db: dbOf(held ?? sung ?? send?.amount ?? 0), driven: Boolean(send?.by) };
}

/** The amounts still to be asked for, one after the other: a hand is quicker than the answers. */
let wanted: { track: string; to: string; amount: number; stays: boolean } | null = null;
let asking: Promise<void> | null = null;

async function ask(): Promise<void> {
    const { binding } = useCoreRuntime.getState();
    while (binding && wanted) {
        const { track, to, amount, stays } = wanted;
        wanted = null;
        await binding.applyEdit((model, claimed) => sendLines(model, track, to, amount, (base, patch) => {
            let id = base;
            for (let n = 2; patch.nodes.has(id) || claimed.has(id) || isKeptFree(id); n++) id = `${base}-${n}`;
            return id;
        }, stays), 'Send', { inGesture: true });
    }
}

function want(next: NonNullable<typeof wanted>): Promise<void> {
    wanted = next;
    asking ??= ask().finally(() => { asking = null; });
    return asking;
}

/** A head shows the part of a sound: at its right end is all of it. */
const WAY = headWay(1);
export const placeOfSend = WAY.placeOf;

/** What goes from the track `trackId` to the shared effect `to`, in a hand: one step of undo, however far it goes. */
function hold(trackId: string, to: string): { from: number; set: (db: number) => void; end: (kept: boolean) => void } {
    const [track, into] = [songId(trackId), songId(to)];
    const [send] = useSends.getState().get(into)?.get(track) ?? [];
    const ref = send && movedBySong(`${send.node}.amount`) ? `${send.node}.amount` : undefined;
    const before = send?.amount ?? 0;
    const from = dbOf((ref ? valueInSong(ref) : undefined) ?? before);
    if (ref) return { from, set: (db) => void turnInSong(ref, amountOf(db)), end: letGo };
    const { beginGesture, endGesture } = useGraphStore.getState();
    beginGesture();
    let amount = before;
    return {
        from,
        set(db) {
            amount = amountOf(db);
            useHeld.setState({ track, to: into, amount }, true);
            void want({ track, to: into, amount, stays: true });
        },
        end(kept) {
            // Pulled all the way down, or never there: no cable is left over.
            void want({ track, to: into, amount: kept ? amount : before, stays: false }).then(() => {
                endGesture();
                useHeld.setState(null, true);
            });
        },
    };
}

/** Let `db` of the track `trackId` go to the shared effect `to`, and none at -60: one step of undo. */
export function setSend(trackId: string, to: string, db: number): void {
    const hand = hold(trackId, to);
    hand.set(db);
    hand.end(true);
}

/** The lid of `trackId` in a hand while its head shows what goes `to` a shared effect, on a head of `width` px. */
export function holdSend(trackId: string, to: string, width: number, fromX: number): { move: (event: PointerEvent) => void; end: (kept: boolean) => void } {
    const { from, set, end } = hold(trackId, to);
    return { move: pullAlong(WAY, from, width, fromX, set), end };
}
