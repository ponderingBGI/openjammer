import { announce } from '../../a11y/announce';
import { InstrumentLoader } from '../../audio/instrumentCatalog';
import { chosenInSong } from '../../song/chosen';
import { chosenClips, stepBehind } from '../../song/editingActions';
import { emptySong } from '../../song/emptySong';
import { shownNotes } from '../../song/playInk';
import { chopNotes, copyNotes, drawNotes, eraseNotes, joinNotes, loosenNotes, noteDragFloor, placeNotes, quantizeNotes, splitNotes, struckTogether, swingNotes, transposeNotes, withRoom } from '../../song/ops';
import { SHUFFLE, swingIn } from '../../song/feel';
import { heardOf, lengthOfRound, roundsOf, tickInSource } from '../../song/rounds';
import { ticksPerMsAt } from '../../song/tempoMap';
import { barStart, meterAt, timebase } from '../../song/time';
import { loopTurnedRound, notesTurnedRound } from '../../song/turnedRound';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack } from '../../song/types';
import type { OpResult } from '../../song/ops';
import type { Verb } from '../../song/verbs';
import { songTransportAudition, useArrangementStore } from '../../store/arrangementStore';
import { gridAt, useEditingContextStore } from '../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { findKey, invertChord, keyName, nextChord, readKey, type Key } from '../../music/key';
import { PLAYED_BY_HAND } from '../../core/liveFaces';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { useGraphStore } from '../../store/graphStore';
import { shouldAutoDetectDrums } from './geometry';

/** Whether a clip's rows are those of a kit: its instrument, its names and its notes tell. */
export function playsDrums(arrangement: Arrangement, track: ArrangementTrack, notes: readonly ArrangementNote[]): boolean {
    const card = useGraphStore.getState().nodes.get(track.ref);
    if (PLAYED_BY_HAND.has(String(card?.data[CORE_KIND_KEY]))) return true;
    const instrument = arrangement.graph.nodes.find((node) => node.ref === track.ref)?.data?.instrumentId;
    const instrumentId = typeof instrument === 'string' ? instrument : undefined;
    return shouldAutoDetectDrums(notes, {
        instrumentIsPercussion: instrumentId !== undefined && InstrumentLoader.getDefinition(instrumentId)?.category === 'percussion',
        trackName: track.name,
        instrumentId,
        ppq: arrangement.ppq,
    });
}

let found: { sources: Arrangement['sources']; key: Key | null } | null = null;

/** The key the song is set to, else the one its notes are in. `null` while there are too few of them to say. */
export function songKey(arrangement: Arrangement): Key | null {
    const set = readKey(arrangement.key);
    if (set) return set;
    if (!found || found.sources !== arrangement.sources) {
        const heard = new Set(arrangement.tracks.flatMap((track) => track.clips.flatMap((clip) => {
            const source = arrangement.sources?.[clip.sourceId];
            return source?.kind === 'midi' && !playsDrums(arrangement, track, source.notes) ? [source] : [];
        })));
        found = { sources: arrangement.sources, key: findKey([...heard].flatMap((source) => source.notes), found?.key) };
    }
    return found.key;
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
    const tb = timebase(arrangement);
    return {
        /** The bar line it is counted from. */
        bar: barStart(tb, clip.startTick),
        shift: roundsOf(clip)[0]!.origin - (clip.sourceStart ?? 0),
        /** The square of the grid one sees; without one, a sixteenth. */
        cell: gridAt(tb, gridUnit, clip.startTick, viewports.arrangement.pxPerTick, true).gridUnitTicks ?? tb.ppq / 4,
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
        drums: here.look?.drums ?? playsDrums(here.arrangement, here.track, here.source.notes),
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
    if (!hand?.notes.length) return;
    const made = copyNotes(hand.arrangement, hand.noteIds, noteDuplicateStep(hand), 0, useArrangementStore.getState().mintId);
    applyAndChoose({ ...made, verbs: withRoom(hand.arrangement, made.verbs, hand.clip.id!) });
}

export function removeNotes(noteIds: readonly string[]): void {
    const { arrangement, apply } = useArrangementStore.getState();
    if (!arrangement || !noteIds.length) return;
    apply(eraseNotes(arrangement, { noteIds }).verbs);
    useEditingContextStore.getState().setSelection('arrangement', { noteIds: [] });
    announce(noteIds.length === 1 ? 'Note erased.' : `${noteIds.length} notes erased.`);
}

/** What a song too young to have a key takes its chords from. */
const NO_KEY: Key = { root: 0, mode: 'major' };

const chordsOf = ({ notes, arrangement }: NotesInHand) => struckTogether(notes, arrangement.ppq ?? 960);

/** On each chosen note a chord of the song's key, and on each chosen chord the next one: turned over, with a seventh, a ninth, and the one note again. */
export function buildChords(): void {
    const hand = notesInHand();
    if (!hand?.notes.length || hand.drums) return;
    const key = songKey(hand.arrangement) ?? NO_KEY;
    const { mintId, apply } = useArrangementStore.getState();
    const gone: string[] = [];
    const more: { tick: number; durTick: number; pitch: number; vel?: number }[] = [];
    const moved = new Map<string, number>();
    for (const held of chordsOf(hand)) {
        const pitches = held.map((note) => note.pitch);
        const next = nextChord(pitches, key);
        if (!next) continue;
        if (next === 'turn') {
            const to = invertChord(pitches, key);
            for (const note of held) if (to.has(note.pitch)) moved.set(note.id, to.get(note.pitch)!);
            continue;
        }
        const [root] = held;
        gone.push(...held.filter((note) => !next.includes(note.pitch)).map((note) => note.id));
        for (const pitch of next) if (!pitches.includes(pitch)) more.push({ tick: root!.tick, durTick: root!.durTick, pitch, vel: root!.vel });
    }
    const drawn = drawNotes(hand.arrangement, hand.clip.id!, more, mintId);
    const verbs = [...eraseNotes(hand.arrangement, { noteIds: gone }).verbs, ...placeNotes(hand.arrangement, moved).verbs, ...drawn.verbs];
    if (!verbs.length) return;
    apply(verbs);
    useEditingContextStore.getState().setSelection('arrangement', { noteIds: [...hand.noteIds.filter((id) => !gone.includes(id)), ...(drawn.selectedNoteIds ?? [])] });
    announce('Chord changed.');
}

/** The chosen notes in pieces as long as the square of the grid one sees. */
export const choppedNotes = ({ arrangement, noteIds, cell }: NotesInHand): OpResult => chopNotes(arrangement, noteIds, cell, useArrangementStore.getState().mintId);

export function chopChosenNotes(): void {
    const hand = notesInHand();
    if (hand && applyAndChoose(choppedNotes(hand))) announce('Notes chopped.');
}

/** What is struck again and again becomes one note, and a tune is held from note to note. */
export function joinChosenNotes(): void {
    const hand = notesInHand();
    if (hand && applyAndChoose(joinNotes(hand.arrangement, hand.noteIds))) announce('Notes joined.');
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
export function quantizedNotes({ arrangement, noteIds, shift, bar, cell }: Pick<NotesInHand, 'arrangement' | 'noteIds' | 'shift' | 'bar' | 'cell'>): OpResult {
    // The grid is the song's; a note counts from the start of its source.
    return quantizeNotes(arrangement, noteIds, { startGrid: cell, position: shift - bar });
}

export function quantizeChosenNotes(): void {
    const hand = notesInHand();
    if (!hand) return;
    const { verbs } = quantizedNotes(hand);
    if (verbs.length) useArrangementStore.getState().apply(verbs);
}

/** Do something to every note of the chosen clips, in one step; what several of them play is changed once. */
function editClips(clips: ArrangementClip[], edit: (arrangement: Arrangement, noteIds: string[], clip: ArrangementClip) => OpResult, also: readonly Verb[] = []): void {
    const { arrangement, apply } = useArrangementStore.getState();
    if (!arrangement) return;
    const played = new Map(clips.map((clip) => [clip.sourceId, clip]));
    const edits = [...played.values()].map((clip) => {
        const source = arrangement.sources?.[clip.sourceId];
        return edit(arrangement, source?.kind === 'midi' ? source.notes.flatMap((note) => note.id ?? []) : [], clip);
    });
    // One that cannot come along holds the others back: half a song in another key is no song.
    const verbs = edits.some(({ rejected }) => rejected) ? [] : edits.flatMap((done) => done.verbs);
    if (verbs.length) apply([...verbs, ...also]);
}

/** What the clips that are meant play: the chosen ones, else the one a person is inside of, else all of the song. */
function clipsInHand() {
    const { arrangement } = useArrangementStore.getState();
    const chosen = chosenInSong();
    const ids = chosen && new Set('clipIds' in chosen ? chosen.clipIds : []);
    return (arrangement?.tracks ?? []).flatMap((track) => track.clips.flatMap((clip) =>
        (!ids || ids.has(clip.id!) ? [{ track, clip, source: arrangement!.sources?.[clip.sourceId] }] : [])));
}

export const notesToQuantize = (): ArrangementClip[] => clipsInHand().flatMap(({ clip, source }) => (source?.kind === 'midi' ? [clip] : []));
export const quantizeClips = (): void => editClips(notesToQuantize(), (arrangement, noteIds, clip) => quantizedNotes({ arrangement, noteIds, ...gridOf(arrangement, clip) }));

/** Every second eighth late, or sixteenth: of the chosen notes, else of all that is meant, which swing together. */
export function swingTunes(): void {
    const hand = notesInHand();
    const chosen = hand && hand.noteIds.length > 0 ? new Set(hand.noteIds) : null;
    const { arrangement } = useArrangementStore.getState();
    const clips = chosen ? [hand!.clip] : notesToQuantize();
    if (!arrangement) return;
    const places = clips.flatMap((clip) => {
        const source = arrangement.sources?.[clip.sourceId];
        const { shift, bar } = gridOf(arrangement, clip);
        return source?.kind === 'midi' ? source.notes.flatMap(({ id, tick }) => (!chosen || chosen.has(id!) ? [tick + shift - bar] : [])) : [];
    });
    const { step, late } = swingIn(places, meterAt(timebase(arrangement), clips[0]?.startTick ?? 0).ticksPerBeat);
    // Asked twice, it is the same swing.
    if (!late) editClips(clips, (song, noteIds, clip) => {
        const { shift, bar } = gridOf(song, clip);
        return swingNotes(song, chosen ? [...chosen] : noteIds, { step, share: SHUFFLE, position: shift - bar });
    });
}

/** The chosen notes from the last to the first, in the time they take; else all that the chosen clips play. */
export function reverseTunes(): void {
    const hand = notesInHand();
    if (hand && hand.noteIds.length > 0) {
        const { verbs } = notesTurnedRound(hand.arrangement, new Set(hand.noteIds));
        if (verbs.length) useArrangementStore.getState().apply(verbs);
        return;
    }
    const { arrangement, apply } = useArrangementStore.getState();
    const clips = notesToQuantize();
    // Clips that play the same bars have them turned round once, and each loop then begins where it ended.
    const parts = new Map(clips.map((clip) => {
        const from = clip.sourceStart ?? 0;
        const to = from + lengthOfRound(clip);
        return [`${clip.sourceId} ${from} ${to}`, { sourceId: clip.sourceId, from, to }] as const;
    }));
    const verbs = [...parts.values()].flatMap(({ sourceId, from, to }) => {
        const source = arrangement!.sources?.[sourceId];
        const ids = source?.kind === 'midi' ? source.notes.flatMap(({ id }) => id ?? []) : [];
        return notesTurnedRound(arrangement!, new Set(ids), [from, to]).verbs;
    });
    if (verbs.length) apply([...verbs, ...clips.flatMap(loopTurnedRound)]);
}

/** How far beside the beat a hand is, in milliseconds, and how much softer or harder. */
const LOOSE = { ms: 15, hard: 12 };

/** The chosen notes, else all that is meant, as a hand plays them. Asked again, looser. */
export function loosenTunes(): void {
    const hand = notesInHand();
    const chosen = hand && hand.noteIds.length > 0 ? hand.noteIds : null;
    editClips(chosen ? [hand!.clip] : notesToQuantize(), (song, noteIds, clip) => {
        return loosenNotes(song, chosen ?? noteIds, { position: gridOf(song, clip).shift, from: clip.startTick, ticks: LOOSE.ms * ticksPerMsAt(song, clip.startTick), hard: LOOSE.hard });
    });
}

/**
 * What another key is meant for. Never drums: another key of a kit is another drum. A whole song only
 * when it is all notes, for a recording would stay behind in the old key.
 */
export function tunesInHand(): ArrangementClip[] {
    const { arrangement } = useArrangementStore.getState();
    const clips = clipsInHand();
    if (!chosenInSong() && clips.some(({ source }) => source?.kind !== 'midi')) return [];
    return clips.flatMap(({ track, clip, source }) => (source?.kind === 'midi' && !playsDrums(arrangement!, track, source.notes) ? [clip] : []));
}

/** The same of what was just played and is not a clip yet. */
export const tunesJustPlayed = (): boolean => {
    const { arrangement } = useArrangementStore.getState();
    const song = arrangement ?? emptySong();
    return shownNotes().some(({ name, notes }) => !playsDrums(song, { ref: '', name, clips: [] }, notes));
};

/** Up or down by semitones. With all of the song goes the key it is set to. */
export function transposeTunes(semitones: number): void {
    const key = chosenInSong() ? null : readKey(useArrangementStore.getState().arrangement?.key);
    editClips(tunesInHand(), (arrangement, noteIds) => transposeNotes(arrangement, noteIds, semitones), key ? [{ kind: 'setKey', key: keyName({ ...key, root: key.root + semitones }) }] : []);
}

export function transposeChosenNotes(semitones: number): void {
    const hand = notesInHand();
    if (!hand) return;
    const { verbs } = transposeNotes(hand.arrangement, hand.noteIds, semitones);
    if (verbs.length) useArrangementStore.getState().apply(verbs);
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
