import { quantizeNotes } from '../../song/ops';
import { timebase } from '../../song/time';
import { songTransportAudition, useArrangementStore } from '../../store/arrangementStore';
import { gridTicks, useEditingContextStore } from '../../store/editingContextStore';

export function applyPianoRollQuantize(noteIds: readonly string[], surface: 'arrangement' | 'pianoroll' = 'pianoroll'): void {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    if (!arrangement || !noteIds.length) return;
    const editing = useEditingContextStore.getState();
    const tb = timebase(arrangement);
    const startGrid = gridTicks(editing.quantizeGrid, tb.ticksPerBeat, tb.ticksPerBar, editing.viewports.pianoroll.pxPerTick, true);
    if (!startGrid) return;
    const result = quantizeNotes(arrangement, noteIds, {
        startGrid,
        snapStart: editing.quantizeSnapStart,
        snapEnd: editing.quantizeSnapEnd,
        strength: editing.quantizeStrength,
        swing: editing.quantizeSwing,
        threshold: editing.quantizeThreshold,
        position: store.playheadTick,
    });
    if (result.verbs.length) store.apply(result.verbs, { surface });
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
