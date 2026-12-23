import { InstrumentLoader } from '../../audio/instrumentCatalog';
import { quantizeNotes } from '../../song/ops';
import { timebase } from '../../song/time';
import type { Arrangement, ArrangementNote, ArrangementTrack } from '../../song/types';
import { songTransportAudition, useArrangementStore } from '../../store/arrangementStore';
import { gridTicks, useEditingContextStore } from '../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { shouldAutoDetectDrums } from './geometry';

/** Whether a clip's rows are those of a kit: its instrument, its names and its notes tell. */
export function playsDrums(arrangement: Arrangement, track: ArrangementTrack, notes: readonly ArrangementNote[]): boolean {
    const instrument = arrangement.graph.nodes.find((node) => node.ref === track.ref)?.data?.instrumentId;
    const instrumentId = typeof instrument === 'string' ? instrument : undefined;
    return shouldAutoDetectDrums(notes, {
        instrumentIsPercussion: instrumentId !== undefined && InstrumentLoader.getDefinition(instrumentId)?.category === 'percussion',
        trackName: track.name,
        instrumentId,
        ppq: arrangement.ppq,
    });
}

/** The clip one is inside of, with what it is made of. */
function clipInside() {
    const { inside, openLanes } = useTrackLaneViewStore.getState();
    const { arrangement } = useArrangementStore.getState();
    const track = arrangement?.tracks.find((item) => (item.id ?? item.ref) === inside?.trackId);
    const clip = track?.clips.find((item) => item.id === inside?.clipId);
    const source = clip && arrangement?.sources?.[clip.sourceId];
    return inside && arrangement && track && clip && source?.kind === 'midi' ? { inside, look: openLanes[inside.trackId], arrangement, track, clip, source } : null;
}

/** Rows for a kit, or keys, where the notes and names told the other. */
export function toggleDrumRows(): void {
    const here = clipInside();
    if (here) useTrackLaneViewStore.getState().lookInside({ drums: !(here.look?.drums ?? playsDrums(here.arrangement, here.track, here.source.notes)), pitches: undefined });
}

/** Notes one after the other from the letters, from the start of the clip. */
export function toggleStepEntry(): void {
    const here = clipInside();
    if (!here) return;
    const { stepEntry, setStepEntry } = useEditingContextStore.getState();
    setStepEntry(stepEntry.trackId === here.inside.trackId ? { trackId: null } : { trackId: here.inside.trackId, positionTick: here.clip.startTick });
}

/** Notes onto the grid one sees; without one, onto sixteenths. */
export function applyPianoRollQuantize(noteIds: readonly string[]): void {
    const store = useArrangementStore.getState();
    const { arrangement } = store;
    if (!arrangement || !noteIds.length) return;
    const { gridUnit, viewports, enteredClipId } = useEditingContextStore.getState();
    const { ticksPerBeat, ticksPerBar } = timebase(arrangement);
    const startGrid = gridTicks(gridUnit, ticksPerBeat, ticksPerBar, viewports.arrangement.pxPerTick, true) ?? ticksPerBeat / 4;
    // The grid is the song's; a note counts from the start of its source.
    const clip = arrangement.tracks.flatMap((track) => track.clips).find((item) => item.id === enteredClipId);
    const { verbs } = quantizeNotes(arrangement, noteIds, { startGrid, position: clip ? clip.startTick - (clip.sourceStart ?? 0) : 0 });
    if (verbs.length) store.apply(verbs);
}

export type PianoRollAuditionToken = number;

interface AuditionVoice {
    readonly token: PianoRollAuditionToken;
    readonly trackRef: string;
    readonly pitch: number;
    /** Lets the key go on the song's own transport (the core). */
    readonly release: () => void;
}

let nextAuditionToken = 1;
const auditionVoices = new Map<PianoRollAuditionToken, AuditionVoice>();

function releaseAuditionVoice(voice: AuditionVoice): void {
    if (!auditionVoices.delete(voice.token)) return;
    voice.release();
}

/** Release one exact audition voice. */
export function releasePianoRollAudition(token: PianoRollAuditionToken): void {
    const voice = auditionVoices.get(token);
    if (voice) releaseAuditionVoice(voice);
}

/** Terminal cleanup for a piano-roll close or unmount. Does not own transport. */
export function cancelPianoRollAuditions(): void {
    for (const voice of [...auditionVoices.values()]) releaseAuditionVoice(voice);
}

export function auditionPianoRollNote(
    trackRef: string,
    pitch: number,
    velocity: number,
    phase: 'on' | 'off',
    token?: PianoRollAuditionToken,
): PianoRollAuditionToken | null {
    const store = useArrangementStore.getState();
    if (phase === 'off') {
        const voice = token === undefined
            ? [...auditionVoices.values()].find((candidate) => candidate.trackRef === trackRef && candidate.pitch === pitch)
            : auditionVoices.get(token);
        if (voice) releaseAuditionVoice(voice);
        return null;
    }

    const arrangement = store.arrangement;
    if (!arrangement || store.isPlaying) return null;
    // The engine plays the song: the key sounds through the track's own
    // node, on whatever instrument it plays. Before it does, nothing sounds.
    const audition = songTransportAudition();
    if (!audition) return null;
    const track = arrangement.tracks.find((item) => item.ref === trackRef || item.id === trackRef);
    if (!track) return null;
    const trackId = track.id ?? track.ref;
    const voiceToken = nextAuditionToken++;
    audition(trackId, pitch, Math.min(48, velocity), true);
    auditionVoices.set(voiceToken, { token: voiceToken, trackRef, pitch, release: () => audition(trackId, pitch, 0, false) });
    return voiceToken;
}
