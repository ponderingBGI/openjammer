/**
 * What is played is kept, with no Record: every phrase of the session, as the
 * hand played it. It is ink that is still wet, drawn in its instrument's lane;
 * a press puts it into the song. Nothing here is in it until then.
 *
 * With the transport held a phrase stands where the playhead does, its first
 * note first; while it rolls, where it was heard. Inside a clip it goes into
 * that clip either way.
 */

import { create } from 'zustand';
import { useArrangementStore } from '../store/arrangementStore';
import { laneOf, laneTrack, type OpenLane } from './beginSong';
import type { OpResult } from './ops';
import { timebase } from './time';
import type { Arrangement, ArrangementClip, ArrangementTrack, MidiSource } from './types';
import type { Verb } from './verbs';

export interface InkNote {
    /** From the phrase's start. */
    tick: number;
    /** How long it is held; so far, while it is `down`. */
    durTick: number;
    pitch: number;
    vel: number;
    /** Held by a finger, or by the pedal alone. */
    down?: 'key' | 'pedal';
}

export interface Phrase {
    id: number;
    /** The keyboard it came from: a node of the patch. */
    node: string;
    /** The instrument it was played on, whose lane it stays in when the keyboard moves on. */
    on: string;
    startTick: number;
    /** Played along with the rolling song, so its place in time is meant. */
    along: boolean;
    /** Played from inside a clip, with the playhead in it and at rest. */
    inside?: boolean;
    startedAt: number;
    ticksPerMs: number;
    notes: InkNote[];
    /** It is in the song now. */
    kept?: boolean;
    /** The notes it was made there, also while undo has taken them out. */
    made?: readonly string[];
    /** Wiped away by hand. */
    wiped?: boolean;
}

/** Where the song is when a note is played. */
export interface InkPlace {
    tick: number;
    rolling: boolean;
    inside?: boolean;
    ticksPerMs: number;
}

/** Hands off the keys for this long, and what comes next is another phrase. */
export const PHRASE_GAP_MS = 3000;
/** A place the rolling song is at that is this far from where the phrase says is another pass, or a seek. */
const LOST_MS = 400;
const PHRASES_KEPT = 200;

interface InkState {
    phrases: Phrase[];
    /** For an instrument whose earlier phrase is looked at: which. */
    looked: Record<string, number>;
    pedals: Record<string, boolean>;
    press: (node: string, pitch: number, vel: number, at: number, place: InkPlace, on?: string) => void;
    release: (node: string, pitch: number | null, at: number) => void;
    pedal: (node: string, on: boolean, at: number) => void;
    /** Look at the phrase before (-1) or after (1) the one shown. */
    look: (on: string, by: -1 | 1) => void;
    wipe: (id: number) => void;
    setKept: (id: number, kept: boolean, made?: readonly string[]) => void;
    clear: () => void;
}

const ticksAt = (phrase: Phrase, at: number): number => Math.max(0, Math.round((at - phrase.startedAt) * phrase.ticksPerMs));
const endOf = (phrase: Phrase): number => Math.max(0, ...phrase.notes.map((note) => note.tick + note.durTick));
const isDown = (phrase: Phrase): boolean => phrase.notes.some((note) => note.down);

/** Whether a note at `at` goes on with `phrase`, or begins another. */
function goesOn(phrase: Phrase, at: number, place: InkPlace): boolean {
    // One that was in the song is what redo puts back: what comes after undo is its own.
    if (phrase.kept || phrase.made || phrase.wiped || phrase.along !== place.rolling || phrase.inside !== place.inside || phrase.ticksPerMs !== place.ticksPerMs) return false;
    if (place.rolling) {
        if (Math.abs(phrase.startTick + ticksAt(phrase, at) - place.tick) > LOST_MS * place.ticksPerMs) return false;
    } else if (Math.round(place.tick) !== phrase.startTick) return false;
    return isDown(phrase) || at - phrase.startedAt - endOf(phrase) / phrase.ticksPerMs < PHRASE_GAP_MS;
}

/** End the notes `which` picks: they were held until `at`. */
function lift(phrases: Phrase[], node: string, at: number, which: (note: InkNote) => InkNote | null): Phrase[] {
    return phrases.map((phrase) => {
        if (phrase.node !== node || !isDown(phrase)) return phrase;
        let changed = false;
        const notes = phrase.notes.map((note) => {
            const next = note.down ? which({ ...note, durTick: Math.max(1, ticksAt(phrase, at) - note.tick) }) : null;
            if (next) changed = true;
            return next ?? note;
        });
        return changed ? { ...phrase, notes } : phrase;
    });
}
const ended = ({ tick, durTick, pitch, vel }: InkNote): InkNote => ({ tick, durTick, pitch, vel });

let lastId = 0;

export const useInk = create<InkState>((set) => ({
    phrases: [],
    looked: {},
    pedals: {},
    press: (node, pitch, vel, at, place, on = node) => set((state) => {
        // Struck again while it still sounds, the old one ends there.
        const phrases = lift(state.phrases, node, at, (note) => (note.pitch === pitch ? ended(note) : null));
        const last = phrases.filter((phrase) => phrase.node === node && phrase.on === on).at(-1);
        const phrase = last && goesOn(last, at, place) ? last : null;
        const { [on]: _looked, ...looked } = state.looked;
        if (phrase) {
            const note: InkNote = { tick: ticksAt(phrase, at), durTick: 1, pitch, vel, down: 'key' };
            return { looked, phrases: phrases.map((item) => (item === phrase ? { ...item, notes: [...item.notes, note] } : item)) };
        }
        const fresh: Phrase = { id: ++lastId, node, on, startTick: Math.round(place.tick), along: place.rolling, inside: place.inside, startedAt: at, ticksPerMs: place.ticksPerMs, notes: [{ tick: 0, durTick: 1, pitch, vel, down: 'key' }] };
        return { looked, phrases: [...phrases, fresh].slice(-PHRASES_KEPT) };
    }),
    release: (node, pitch, at) => set((state) => {
        const phrases = lift(state.phrases, node, at, (note) => {
            if (note.down !== 'key' || (pitch !== null && note.pitch !== pitch)) return null;
            return state.pedals[node] && pitch !== null ? { ...note, down: 'pedal' } : ended(note);
        });
        return { phrases };
    }),
    pedal: (node, on, at) => set((state) => ({
        pedals: { ...state.pedals, [node]: on },
        phrases: on ? state.phrases : lift(state.phrases, node, at, (note) => (note.down === 'pedal' ? ended(note) : null)),
    })),
    look: (on, by) => set((state) => {
        const all = wetPhrases(state.phrases, on);
        const at = all.indexOf(shownPhrase(state, on)!);
        const next = all[at + by];
        return next ? { looked: { ...state.looked, [on]: next.id } } : {};
    }),
    wipe: (id) => set((state) => ({ phrases: state.phrases.map((phrase) => (phrase.id === id ? { ...phrase, wiped: true } : phrase)) })),
    setKept: (id, kept, made) => set((state) => ({ phrases: state.phrases.map((phrase) => (phrase.id === id ? { ...phrase, kept, made: made ?? phrase.made } : phrase)) })),
    clear: () => set({ phrases: [], looked: {}, pedals: {} }),
}));

/** The phrases played on an instrument that are not in the song yet, the latest last. */
export function wetPhrases(phrases: readonly Phrase[], on: string): Phrase[] {
    return phrases.filter((phrase) => phrase.on === on && !phrase.kept && !phrase.wiped);
}

/** The phrase to show in the lane of the instrument `on`: the one looked at, or the latest as long as nothing later was kept or wiped. */
export function shownPhrase(state: Pick<InkState, 'phrases' | 'looked'>, on: string): Phrase | null {
    const mine = state.phrases.filter((phrase) => phrase.on === on);
    const looked = mine.find((phrase) => state.looked[on] === phrase.id && !phrase.kept && !phrase.wiped);
    const last = mine.at(-1);
    return looked ?? (last && !last.kept && !last.wiped ? last : null);
}

/** How long a phrase is, its held notes as long as they are held now. */
function phraseTicks(phrase: Phrase, at: number): number {
    return Math.max(endOf(phrase), isDown(phrase) ? ticksAt(phrase, at) : 0, 1);
}

/** Where notes of a phrase go: into a clip that is there, or a new one from `from` to `to`. Their ticks are the song's. */
interface Landing {
    clip?: ArrangementClip;
    from: number;
    to: number;
    notes: InkNote[];
}

const clipEnd = (clip: ArrangementClip): number => clip.startTick + clip.lengthTick;
/** Whether two clips of one source show other parts of it, as the halves of one that was split do. */
const apart = (a: ArrangementClip, b: ArrangementClip): boolean => {
    const [from, to] = [a.sourceStart ?? 0, b.sourceStart ?? 0];
    return from + a.lengthTick <= to || to + b.lengthTick <= from;
};

/** The highest layer there is there: clips on one layer are all heard, and those under it are not. */
function heardLayer(track: ArrangementTrack, from: number, to: number): number {
    return Math.max(0, ...track.clips.filter((clip) => clip.startTick < to && from < clipEnd(clip)).map((clip) => clip.layerIndex ?? 0));
}

/** The top clip at `tick`, if notes can go into it. */
function clipToJoin(clips: readonly ArrangementClip[], tick: number): ArrangementClip | undefined {
    let top: ArrangementClip | undefined;
    for (const clip of clips) {
        if (clip.startTick <= tick && tick < clipEnd(clip) && (clip.layerIndex ?? 0) >= (top?.layerIndex ?? 0)) top = clip;
    }
    return top && !top.locked && top.domain !== 'samples' ? top : undefined;
}

/**
 * What was played along, or inside a clip, goes into the clips it was played over, so that all
 * that was heard together stays, and into new ones of whole bars between them.
 * The rest becomes one clip from the playhead on. What a count-in at the
 * song's start let sound early is on its first beat.
 */
function landings(phrase: Phrase, clips: readonly ArrangementClip[], ticksPerBar: number, at: number): Landing[] {
    const placed = (from: number) => phrase.notes.map((note) => {
        const tick = Math.max(0, from + note.tick);
        const end = from + note.tick + (note.down ? ticksAt(phrase, at) - note.tick : note.durTick);
        return { ...ended(note), tick, durTick: Math.max(1, end - tick) };
    });
    if (!phrase.along && !phrase.inside) {
        // Its place is only where the playhead stood: with no room there, it goes on after what is.
        let from = phrase.startTick;
        const size = Math.ceil(phraseTicks(phrase, at) / ticksPerBar) * ticksPerBar;
        for (const clip of [...clips].sort((a, b) => a.startTick - b.startTick)) {
            if (clip.startTick < from + size && from < clipEnd(clip)) from = Math.ceil(clipEnd(clip) / ticksPerBar) * ticksPerBar;
        }
        return [{ from, to: from + size, notes: placed(from) }];
    }
    const found: Landing[] = [];
    const last = phrase.startTick + phraseTicks(phrase, at) + ticksPerBar;
    const heard = clips.filter((clip) => !clip.mute && clipEnd(clip) > phrase.startTick - ticksPerBar && clip.startTick < last);
    for (const note of placed(phrase.startTick)) {
        const clip = clipToJoin(heard, note.tick);
        const end = Math.ceil((note.tick + note.durTick) / ticksPerBar) * ticksPerBar;
        const before = heard.map(clipEnd).filter((tick) => tick <= note.tick);
        const next = Math.min(...heard.map((item) => item.startTick).filter((tick) => tick > note.tick));
        const landing = found.find((item) => (clip ? item.clip === clip : !item.clip && !before.some((tick) => tick > item.from)));
        if (landing) {
            landing.notes.push(note);
            if (!clip) landing.to = Math.max(landing.to, Math.min(end, next));
        } else if (clip) found.push({ clip, from: clip.startTick, to: clipEnd(clip), notes: [note] });
        else found.push({ from: Math.max(Math.floor(note.tick / ticksPerBar) * ticksPerBar, ...before), to: Math.min(end, next), notes: [note] });
    }
    return found;
}

/** From where to where a phrase goes when it is kept, and where its first note is. */
export function phraseWindow(phrase: Phrase, track: Pick<ArrangementTrack, 'clips'> | undefined, ticksPerBar: number, at = phrase.startedAt): { from: number; to: number; notesAt: number } {
    const found = landings(phrase, track?.clips ?? [], ticksPerBar, at);
    const from = Math.min(...found.map((landing) => landing.from));
    return { from, to: Math.max(...found.map((landing) => landing.to)), notesAt: phrase.along || phrase.inside ? phrase.startTick : from };
}

/** The phrase in the song on `trackId`, one step of undo. */
export function phraseEdit(arrangement: Arrangement, trackId: string, phrase: Phrase, ticksPerBar: number, at: number, mintId: (prefix: string) => string): OpResult {
    const track = arrangement.tracks.find((item) => (item.id ?? item.ref) === trackId);
    if (!track) return { verbs: [], rejected: `no track "${trackId}"` };
    const verbs: Verb[] = [];
    const selectedClipIds: string[] = [];
    const selectedNoteIds: string[] = [];
    /** The notes there are in each source now, for where the next one goes. */
    const counts = new Map<string, number>();
    const write = (source: MidiSource, notes: MidiSource['notes']) => {
        const there = counts.get(source.id) ?? source.notes.length;
        counts.set(source.id, there + notes.length);
        verbs.push(...notes.map((note, index): Verb => ({ kind: 'addNote', sourceId: source.id, index: there + index, note })));
    };
    for (const { clip, from, to, notes } of landings(phrase, track.clips, ticksPerBar, at)) {
        const start = from - (clip?.sourceStart ?? 0);
        const written = notes.map((note) => ({ id: mintId('note'), tick: note.tick - start, durTick: clip ? Math.min(note.durTick, to - note.tick) : note.durTick, pitch: note.pitch, vel: note.vel }));
        selectedNoteIds.push(...written.map((note) => note.id));
        const source = clip && arrangement.sources?.[clip.sourceId];
        if (clip && source?.kind === 'midi') {
            // A copy that shares its notes with others gets its own: each note is heard where it was played.
            const shared = arrangement.tracks.some((item) => item.clips.some((other) => other !== clip && other.sourceId === source.id && !apart(clip, other)));
            if (shared) {
                const own: MidiSource = { ...source, id: mintId('src:midi'), notes: [...source.notes.map((note) => ({ ...note, id: mintId('note') })), ...written] };
                verbs.push({ kind: 'addSource', source: own }, { kind: 'setClipSource', clipId: clip.id!, sourceId: own.id, sourceStart: clip.sourceStart });
            } else write(source, written);
            selectedClipIds.push(clip.id!);
            continue;
        }
        const sourceId = mintId('src:midi');
        const clipId = mintId('clip');
        const name = track.name ?? 'Clip';
        const layer = heardLayer(track, from, to);
        verbs.push(
            { kind: 'addSource', source: { id: sourceId, kind: 'midi', name, notes: written, lengthTick: to - from } },
            { kind: 'addClip', trackId, clip: { id: clipId, sourceId, startTick: from, lengthTick: to - from, name, ...(layer ? { layerIndex: layer } : {}) } },
        );
        selectedClipIds.push(clipId);
    }
    return { verbs: [{ kind: 'compound', verbs }], selectedClipIds, selectedNoteIds };
}

/** Keep a phrase: its ink dries into its track, which an instrument that has none gets with it. */
export function keepPhrase(phrase: Phrase, on: string | OpenLane | undefined): void {
    const { mintId } = useArrangementStore.getState();
    const { song, trackId, verbs } = laneTrack(on, mintId);
    const made = phraseEdit(song, trackId, phrase, timebase(song).ticksPerBar, performance.now(), mintId);
    if (!made.selectedNoteIds) return;
    useArrangementStore.getState().apply([{ kind: 'compound', verbs: [...verbs, ...made.verbs] }]);
    useInk.getState().setKept(phrase.id, true, made.selectedNoteIds);
}

/** Keep what was played last, wherever it belongs. Whether there was something to keep. */
export function keepLatest(): boolean {
    const state = useInk.getState();
    const last = state.phrases.at(-1);
    const phrase = last && shownPhrase(state, last.on);
    const on = phrase && laneOf(phrase.on);
    if (!phrase || !on) return false;
    keepPhrase(phrase, on);
    return true;
}
