import { useArrangementStore } from '../store/arrangementStore';
import { beginSong, firstLane, inHands, laneOf, laneTrack, sungInto, type OpenLane } from './beginSong';
import { hearsOthers } from './groups';
import { endTake } from './hands';
import { useInk } from './ink';

/** The track an agent made ready for a take (`record voice ready`): the next press of Record is for that one, while it is armed. */
let ready: string | undefined;
export const readyFor = (track: string): void => { ready = track; };

/**
 * Record, whatever is there. With no song it starts one. The take goes where the hands are: into
 * the tracks the keyboards play now, or into a new one for an instrument that
 * has none, never over the part of another. A microphone is one of these when it
 * is chosen, was sung into last, or is all there is. `instrument` is recorded alone.
 * Pressed while recording, it ends the take, also the one that is kept without it (`hands.ts`).
 */
export function recordNow(instrument?: string): void {
    if (instrument === undefined && endTake()) return;
    const { isRecording, armedTrackIds, armTrack } = useArrangementStore.getState();
    if (!isRecording) {
        const meant = instrument === undefined && ready !== undefined && armedTrackIds.includes(ready) ? [ready] : undefined;
        ready = undefined;
        const into = meant ?? takesOf(instrument === undefined ? [...sungInto(), ...inHands()] : [instrument]);
        for (const id of armedTrackIds) if (!into.includes(id)) armTrack(id, false);
        if (!into.map((id) => armedTrackIds.includes(id) || armTrack(id, true).ok).some(Boolean)) return;
    }
    void useArrangementStore.getState().record();
}

/** With nothing to play yet, the take waits for the keyboard that is plugged in next. */
const TO_COME: OpenLane = { instrument: 'track-1', also: [], name: 'Track 1' };

/** The tracks a take of `instruments` goes into. One track at most is made for it: what else is played stays in sight as ink. */
function takesOf(instruments: readonly string[]): string[] {
    const meant = new Set([useInk.getState().phrases.at(-1)?.on, ...sungInto()]);
    const all = beginSong(firstLane() ?? instruments.map(laneOf).find((lane) => typeof lane === 'object') ?? TO_COME).tracks;
    const lanes = instruments.map((on) => ({ on, lane: laneOf(on) }));
    const tracks = lanes.flatMap(({ lane }) => (typeof lane === 'string' ? [lane] : []));
    const fresh = lanes.filter(({ lane }) => typeof lane === 'object');
    const without = fresh.find(({ on }) => meant.has(on)) ?? (tracks.length ? undefined : fresh[0]);
    if (without) {
        const { apply, mintId } = useArrangementStore.getState();
        const { trackId, verbs } = laneTrack(without.lane, mintId);
        apply(verbs);
        tracks.push(trackId);
    }
    if (tracks.length) return [...new Set(tracks)];
    // Nothing is played by hand: the first track that takes something in by itself.
    const first = all.find((track) => !hearsOthers(all, track.id ?? track.ref));
    return first ? [first.id ?? first.ref] : [];
}
