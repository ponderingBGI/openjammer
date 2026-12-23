import { announce } from '../../a11y/announce';
import { InstrumentLoader } from '../../audio/instrumentCatalog';
import { chosenClips, stepBehind } from '../../song/editingActions';
import { copyNotes, eraseNotes, noteDragFloor, quantizeNotes, splitNotes } from '../../song/ops';
import { heardOf, roundsOf, tickInSource } from '../../song/rounds';
import { timebase } from '../../song/time';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack } from '../../song/types';
import type { OpResult } from '../../song/ops';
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

/** How the notes of a clip lie on the grid. A note's own tick counts from the start of its source; `shift` later it is the song's, the first time it is heard. */
function gridOf(arrangement: Arrangement, clip: ArrangementClip) {
    const { gridUnit, viewports } = useEditingContextStore.getState();
    const { ticksPerBeat, ticksPerBar } = timebase(arrangement);
    return {
        shift: roundsOf(clip)[0]!.origin - (clip.sourceStart ?? 0),
        /** The square of the grid one sees; without one, a sixteenth. */
        cell: gridTicks(gridUnit, ticksPerBeat, ticksPerBar, viewports.arrangement.pxPerTick, true) ?? ticksPerBeat / 4,
    };
}

/** The chosen notes, and what stands around them. */
export function notesInHand() {
    const here = clipInside();
    if (!here) return null;
    const { noteIds } = useEditingContextStore.getState().viewports.arrangement.selection;
    const notes = here.source.notes.filter((note): note is ArrangementNote & { id: string } => note.id !== undefined && noteIds.includes(note.id));
    return {
        ...here,
        notes,
        noteIds: notes.map((note) => note.id),
        ...gridOf(here.arrangement, here.clip),
    };
}

type NotesInHand = NonNullable<ReturnType<typeof notesInHand>>;

/** Where in the song the chosen notes lie, or else the chosen clips. */
export function chosenSpans(): Array<readonly [from: number, to: number]> {
    const hand = notesInHand();
    if (hand?.notes.length) return hand.notes.flatMap((note) => heardOf(note, hand.clip).slice(0, 1).map(({ tick, endTick }) => [tick, endTick] as const));
    return chosenClips().map(({ startTick, lengthTick }) => [startTick, startTick + lengthTick]);
}

const applyAndChoose = ({ verbs, selectedNoteIds }: OpResult): boolean => {
    if (!verbs.length) return false;
    useArrangementStore.getState().apply(verbs);
    if (selectedNoteIds) useEditingContextStore.getState().setSelection('arrangement', { noteIds: selectedNoteIds });
    return true;
};

export function noteDuplicateStep({ notes, cell }: NotesInHand): number {
    return stepBehind(Math.max(...notes.map((note) => note.tick + note.durTick)) - Math.min(...notes.map((note) => note.tick)), cell);
}

/** Another of the chosen notes, right behind them. */
export function duplicateNotes(): void {
    const hand = notesInHand();
    if (hand?.notes.length) applyAndChoose(copyNotes(hand.arrangement, hand.noteIds, noteDuplicateStep(hand), 0, useArrangementStore.getState().mintId));
}

export function removeNotes(noteIds: readonly string[]): void {
    const { arrangement, apply } = useArrangementStore.getState();
    if (!arrangement || !noteIds.length) return;
    apply(eraseNotes(arrangement, { noteIds }).verbs);
    useEditingContextStore.getState().setSelection('arrangement', { noteIds: [] });
    announce(noteIds.length === 1 ? 'Note erased.' : `${noteIds.length} notes erased.`);
}

/** Whether a cut at a tick of the song leaves something of a note on both sides that a hand can take. */
export const cutsNote = ({ arrangement, clip }: NotesInHand, note: ArrangementNote, atTick: number): boolean => {
    const least = noteDragFloor(arrangement.ppq ?? 960);
    const at = tickInSource(clip, atTick);
    return at - note.tick >= least && note.tick + note.durTick - at >= least;
};

/** Cut the chosen notes in two at a tick of the song. */
export function splitChosenNotes(atTick: number): void {
    const hand = notesInHand();
    if (hand && applyAndChoose(splitNotes(hand.arrangement, hand.noteIds, tickInSource(hand.clip, atTick), useArrangementStore.getState().mintId))) announce('Note split.');
}

/** The chosen notes on the grid one sees; without one, on sixteenths. */
export function quantizedNotes({ arrangement, noteIds, shift, cell }: Pick<NotesInHand, 'arrangement' | 'noteIds' | 'shift' | 'cell'>): OpResult {
    // The grid is the song's; a note counts from the start of its source.
    return quantizeNotes(arrangement, noteIds, { startGrid: cell, position: shift });
}

export function quantizeChosenNotes(): void {
    const hand = notesInHand();
    if (!hand) return;
    const { verbs } = quantizedNotes(hand);
    if (verbs.length) useArrangementStore.getState().apply(verbs);
}

/** Every note of the chosen clips so; what several of them play is moved once. */
export function quantizeChosenClips(): void {
    const { arrangement, apply } = useArrangementStore.getState();
    if (!arrangement) return;
    const played = new Map(chosenClips().map((clip) => [clip.sourceId, clip]));
    const verbs = [...played.values()].flatMap((clip) => {
        const source = arrangement.sources?.[clip.sourceId];
        const noteIds = source?.kind === 'midi' ? source.notes.flatMap((note) => note.id ?? []) : [];
        return quantizedNotes({ arrangement, noteIds, ...gridOf(arrangement, clip) }).verbs;
    });
    if (verbs.length) apply(verbs);
}

type PianoRollAuditionToken = number;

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
