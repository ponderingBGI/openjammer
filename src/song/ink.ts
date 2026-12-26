/**
 * What is played is kept, with no Record: every phrase of the session, as the
 * hand played it, or as a microphone heard it (`soundInk.ts`). It is ink that
 * is still wet, drawn in its instrument's lane; a press puts it into the song,
 * and so does playing the song (`playInk.ts`): what is drawn is heard.
 *
 * With the transport held a phrase stands where the playhead does, its first
 * note first; while it rolls, where it was heard. Inside a clip it goes into
 * that clip either way.
 */

import { create } from 'zustand';
import { writeWav } from '../core/coreSamples';
import { PPQ } from '../core/wire';
import { dropSounds, tempoPlayedTo, useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useHistoryStore } from '../store/historyStore';
import { laneOf, laneTrack, type OpenLane } from './beginSong';
import { asKept } from './inTime';
import { drawNotes, ownNotes, type Bent, type GaveWay, type OpResult, type TurnedTempo } from './ops';
import { lengthOfRound, roundAt, roundsOf, tickInSource } from './rounds';
import { MOST_SAMPLES, type Take } from './soundInk';
import { begun, from as linesFrom, moved, pushed, STRIPS, written as stripsWritten, type Strip, type StripLines } from './strips';
import { barEnd, barStart, meterAt, timebase, type Timebase } from './time';
import type { Pace } from './tempoFollow';
import { tempoAt } from './tempoMap';
import type { Arrangement, ArrangementClip, ArrangementTrack, SongTempo } from './types';
import { applyVerbs, type Verb } from './verbs';

export interface InkNote {
    /** From the phrase's start. */
    tick: number;
    /** How long it is held; so far, while it is `down`. */
    durTick: number;
    pitch: number;
    /** While it is `down`: the key that is held, where that is not the note it plays. */
    key?: number;
    vel: number;
    /** Held by a finger, or by the pedal alone. */
    down?: 'key' | 'pedal';
    /** While it is `down`: so long it was held before the phrase began. */
    early?: number;
    /** The MIDI channel it came on: a pad and a key of one pitch are two. */
    channel?: number;
}

export interface Phrase {
    id: number;
    /** The keyboard or the microphone it came from: a node of the patch. */
    node: string;
    /** The instrument it was played on, whose lane it stays in when the keyboard moves on; a microphone is its own. */
    on: string;
    startTick: number;
    /** Where it goes when it is kept, if that is not free in every lane it was played in at once. */
    room?: number;
    /** Played along with the rolling song, so its place in time is meant. */
    along: boolean;
    /** Played from inside a clip, with the playhead in it and at rest. */
    inside?: boolean;
    /** It does not go into the song by itself: a looper recorded it too, and plays it, or it was tried out before the first beat. */
    looped?: boolean;
    startedAt: number;
    ticksPerMs: number;
    notes: InkNote[];
    /** Where the strips beside the keys went meanwhile, from the phrase's start. */
    strips?: StripLines;
    /** What a microphone heard, in place of notes: it grows as it sounds. */
    take?: Take;
    /** The tempo of the song it was sung to, 0 where nothing kept time ({@link tempoSungTo}): said once it is over. */
    bpm?: number;
    /** The tempo it goes at by itself, from its first tick on: the song has it there from when this is in it ({@link useTempoFollows}). */
    pace?: readonly SongTempo[];
    /** When it was begun, by the clock on the wall, where that was before this page or it was had back. */
    at?: number;
    /** On its way into the song. */
    keeping?: boolean;
    /** It is in the song now. */
    kept?: boolean;
    /** A hand kept it, and not the song as it went on: Escape leaves it. */
    meant?: boolean;
    /** The notes or the clip it was made there, also while undo has taken them out. */
    made?: readonly string[];
    /** The notes there that made room for it. */
    gaveWay?: readonly GaveWay[];
    /** What its strips wrote over in a clip that was there. */
    bent?: readonly Bent[];
    /** The tempos of the song from before it brought its own, and with them. */
    turnedTempo?: TurnedTempo;
    /** From where to where in the song it went. */
    lies?: readonly [from: number, to: number];
    /** Wiped away by hand. */
    wiped?: boolean;
    /** Stop was pressed under it: what comes next is another. */
    over?: boolean;
}

/** Where the song is when a note is played. */
export interface InkPlace {
    tick: number;
    rolling: boolean;
    inside?: boolean;
    looped?: boolean;
    ticksPerMs: number;
    /** All that the keys play now, where they play more than one instrument: it is one performance. */
    together?: readonly string[];
    /** Where all of those have room, when one of them has none here: what is played together stays together. */
    room?: number;
}

/** What is struck this little before a beat is meant on it. */
export const EARLY_MS = 60;
/** Hands off the keys for this long, and what comes next is another phrase. */
export const PHRASE_GAP_MS = 3000;
/** A place the rolling song is at that is this far from where the phrase says is another pass, or a seek. */
const LOST_MS = 400;
const PHRASES_KEPT = 200;
/** A phrase that goes on for longer than a long song, with no pause, goes on in another: each note is worked through at every key. */
export const PHRASE_NOTES = 4000;
/** The most samples that wait to be kept, of all phrases together. */
const SAMPLES_KEPT = 2 * MOST_SAMPLES;

/** An instrument a key is heard on, and the note it is there. */
export interface Heard {
    instrument: string;
    pitch: number;
    /** A looper takes it: {@link InkPlace.looped}. */
    looped?: boolean;
    /** The strips of the keyboard that move it too. */
    strips?: readonly Strip[];
}

export interface InkState {
    phrases: Phrase[];
    /** What microphones heard while the song stood still: kept, and in nobody's way. It is in no lane and Play leaves it out, until it is fetched. */
    aside: Phrase[];
    /** For an instrument whose earlier phrase is looked at: which. */
    looked: Record<string, number>;
    pedals: Record<string, boolean>;
    /** Where the strips of a keyboard stand, once they were moved. */
    stand: Record<string, Partial<Record<Strip, number>>>;
    /** A key goes down on `node`, and what it plays (`on`) hears it: more than one where sounds are layered. */
    press: (node: string, key: number, vel: number, at: number, place: InkPlace, on?: string | readonly Heard[], channel?: number) => void;
    release: (node: string, key: number | null, at: number, channel?: number) => void;
    pedal: (node: string, on: boolean, at: number) => void;
    /** A strip of `node` is pushed to `value`, which the instruments `on` hear. */
    push: (node: string, strip: Strip, value: number, at: number, on: readonly string[]) => void;
    /** A phrase begins to sound at a microphone, at `place` in the song. Which one it is. */
    sound: (node: string, take: Take, at: number, place: InkPlace) => number;
    /** The latest that was sung while the song stood goes into its lane, at `tick`. */
    fetch: (tick: number) => void;
    /** Stop was pressed at `at`: what the hands play is over, also what they still hold. */
    end: (ids: readonly number[], at: number) => void;
    /** What a phrase holds has ended, or it goes into the song. */
    turned: (id: number, how?: Pick<Phrase, 'keeping' | 'looped' | 'bpm'>) => void;
    /** The song was at `startTick` at `at`, and the phrase begins there. What was struck before that is the first beat, struck early. */
    begins: (id: number, startTick: number, at: number) => void;
    /** Look at the phrase before (-1) or after (1) the one shown. */
    look: (on: string, by: -1 | 1) => void;
    wipe: (id: number) => void;
    /** They want these gone, or have them after all. */
    wipeAll: (ids: readonly number[], wiped: boolean) => void;
    /** The song got another tempo: these were played as fast as they were, and stand on its beats. */
    retime: (ids: readonly number[], ticksPerMs: number) => void;
    /** They were played at a tempo of their own, and stand on its beats, `room` on in the song. */
    pace: (ids: readonly number[], pace: Pace, since: number, room: number, at: number) => void;
    setKept: (id: number, kept: boolean, how?: Pick<Phrase, 'made' | 'gaveWay' | 'bent' | 'turnedTempo' | 'lies' | 'meant'>) => void;
    /** One that was played before is what its lane shows. */
    again: (phrase: Omit<Phrase, 'id'>) => void;
    /** Phrases of an earlier page, drawn again. */
    bring: (phrases: readonly Omit<Phrase, 'id'>[]) => void;
    clear: () => void;
}

const ticksAt = (phrase: Phrase, at: number): number => Math.max(0, Math.round((at - phrase.startedAt) * phrase.ticksPerMs));
const endOf = (phrase: Phrase): number => (phrase.take ? Math.round(phrase.take.seconds * 1000 * phrase.ticksPerMs) : Math.max(0, ...phrase.notes.map((note) => note.tick + note.durTick)));
/** Its notes as they are written: one still held is as long as it is held until `at`. */
export function notesUntil({ notes, startedAt, ticksPerMs }: Phrase, at: number): InkNote[] {
    const until = Math.round((at - startedAt) * ticksPerMs);
    return notes.map(({ tick, durTick, pitch, vel, down }) => ({ tick, durTick: down ? Math.max(1, until - tick) : durTick, pitch, vel }));
}
const isDown = (phrase: Phrase): boolean => phrase.notes.some((note) => note.down);

/** Whether a note at `at` goes on with `phrase`, or begins another. */
function goesOn(phrase: Phrase, at: number, place: InkPlace): boolean {
    // One that was in the song is what redo puts back: what comes after undo is its own.
    if (phrase.notes.length >= PHRASE_NOTES || phrase.kept || phrase.made || phrase.wiped || phrase.over || phrase.along !== place.rolling || phrase.inside !== place.inside || phrase.looped !== place.looped || phrase.ticksPerMs !== place.ticksPerMs) return false;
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
            const next = note.down ? which({ ...note, durTick: Math.max(1, ticksAt(phrase, at) - note.tick + (note.early ?? 0)) }) : null;
            if (next) changed = true;
            return next ?? note;
        });
        return changed ? { ...phrase, notes } : phrase;
    });
}
const keyOf = (note: InkNote): number => note.key ?? note.pitch;
const ended = ({ tick, durTick, pitch, vel }: InkNote): InkNote => ({ tick, durTick, pitch, vel });

let lastId = 0;

/** The latest phrases, without the oldest sounds where they are too many to hold. */
function latest(phrases: Phrase[]): Phrase[] {
    let samples = 0;
    return phrases.slice(-PHRASES_KEPT).reverse().filter(({ take, kept }) => {
        if (!take || kept) return true;
        samples += take.frames * take.channels;
        return samples <= SAMPLES_KEPT;
    }).reverse();
}

export const useInk = create<InkState>((set) => ({
    phrases: [],
    aside: [],
    looked: {},
    pedals: {},
    stand: {},
    press: (node, key, vel, at, place, on = node, channel) => set((state) => {
        // Struck again while it still sounds, the old one ends there.
        let phrases = lift(state.phrases, node, at, (note) => (keyOf(note) === key && note.channel === channel ? ended(note) : null));
        const looked = { ...state.looked };
        for (const { instrument, pitch, looped = place.looped, strips } of typeof on === 'string' ? [{ instrument: on, pitch: key }] as Heard[] : on) {
            const here = { ...place, looped };
            const going = (which: (phrase: Phrase) => boolean) => {
                const last = phrases.filter((phrase) => phrase.node === node && which(phrase)).at(-1);
                return last && goesOn(last, at, here) ? last : null;
            };
            const phrase = going(({ on: own }) => own === instrument);
            // The other hand of a split keyboard comes in where it does, and not where the first began.
            const first = place.rolling ? null : going(({ on: own }) => place.together?.includes(own) ?? false);
            const begun = phrase ?? first;
            const note: InkNote = { tick: begun ? ticksAt(begun, at) : 0, durTick: 1, pitch, ...(pitch !== key && { key }), vel, down: 'key', channel };
            delete looked[instrument];
            // A wheel that is up as the first note comes is up in the song too.
            const stand = Object.fromEntries((strips ?? []).flatMap((strip) => (state.stand[node]?.[strip] ? [[strip, [{ tick: 0, value: state.stand[node][strip] }]]] : [])));
            if (phrase) phrases = phrases.map((item) => (item === phrase ? { ...item, notes: [...item.notes, note] } : item));
            else phrases = latest([...phrases, { id: ++lastId, node, on: instrument, startTick: Math.round(place.tick), ...(place.room !== undefined && { room: place.room }), along: place.rolling, inside: place.inside, looped, startedAt: first?.startedAt ?? at, ticksPerMs: place.ticksPerMs, notes: [note], ...(Object.keys(stand).length && { strips: stand }) }]);
        }
        return { looked, phrases };
    }),
    sound: (node, take, at, { tick, rolling, looped, ticksPerMs }) => {
        const id = ++lastId;
        const phrase: Phrase = { id, node, on: node, startTick: Math.round(tick), along: rolling, looped, startedAt: at, ticksPerMs, notes: [], take };
        set((state) => {
            // A room is never silent: what it says to a song that stands still moves nothing.
            if (!rolling && !looped) return { aside: latest([...state.aside, phrase]) };
            const { [node]: _looked, ...looked } = state.looked;
            return { looked, phrases: latest([...state.phrases, phrase]) };
        });
        return id;
    },
    fetch: (tick) => set((state) => {
        const phrase = state.aside.filter(({ wiped }) => !wiped).at(-1);
        if (!phrase) return {};
        // Fetched while it still sounds, it is as long as it is now.
        if (!phrase.take?.over) phrase.take?.stop();
        const { [phrase.on]: _looked, ...looked } = state.looked;
        return { looked, aside: state.aside.filter((one) => one !== phrase), phrases: latest([...state.phrases, { ...phrase, startTick: Math.round(tick) }]) };
    }),
    end: (ids, at) => set((state) => ({
        phrases: state.phrases.map((phrase) => (ids.includes(phrase.id)
            ? { ...phrase, over: true, notes: phrase.notes.map((note) => (note.down ? { ...ended(note), durTick: Math.max(1, ticksAt(phrase, at) - note.tick) } : note)) }
            : phrase)),
    })),
    turned: (id, how) => set((state) => {
        const turn = (all: Phrase[]) => (all.some((phrase) => phrase.id === id) ? all.map((phrase) => (phrase.id === id ? { ...phrase, ...how } : phrase)) : all);
        return { phrases: turn(state.phrases), aside: turn(state.aside) };
    }),
    release: (node, key, at, channel) => set((state) => {
        const phrases = lift(state.phrases, node, at, (note) => {
            if (note.down !== 'key' || (key !== null && (keyOf(note) !== key || note.channel !== channel))) return null;
            return state.pedals[node] && key !== null ? { ...note, down: 'pedal' } : ended(note);
        });
        return { phrases };
    }),
    pedal: (node, on, at) => set((state) => ({
        pedals: { ...state.pedals, [node]: on },
        phrases: on ? state.phrases : lift(state.phrases, node, at, (note) => (note.down === 'pedal' ? ended(note) : null)),
    })),
    push: (node, strip, value, at, on) => set((state) => {
        const was = state.stand[node]?.[strip] ?? 0;
        if (value === was) return state;
        // A hand that lifts the keys still moves what rings on, and the next note of the phrase.
        const latestOn = new Map(state.phrases.filter((phrase) => phrase.node === node && on.includes(phrase.on)).map((phrase) => [phrase.on, phrase]));
        const moves = (phrase: Phrase) => !phrase.kept && !phrase.made && !phrase.wiped && !phrase.keeping && at - phraseEnd(phrase, at) < PHRASE_GAP_MS;
        return {
            stand: { ...state.stand, [node]: { ...state.stand[node], [strip]: value } },
            phrases: state.phrases.map((phrase) => (latestOn.get(phrase.on) === phrase && moves(phrase)
                ? { ...phrase, strips: { ...phrase.strips, [strip]: pushed(phrase.strips?.[strip], ticksAt(phrase, at), value, was) } }
                : phrase)),
        };
    }),
    begins: (id, startTick, at) => set((state) => ({
        phrases: state.phrases.map((phrase) => {
            if (phrase.id !== id) return phrase;
            const later = Math.round((phrase.startedAt - at) * phrase.ticksPerMs);
            const notes = phrase.notes.map((note) => ({ ...note, tick: Math.max(0, note.tick + later), early: Math.max(0, -note.tick - later) }));
            return { ...phrase, startTick, startedAt: at, notes, strips: linesFrom(phrase.strips, -later) };
        }),
    })),
    look: (on, by) => set((state) => {
        const all = wetPhrases(state.phrases, on);
        const at = all.indexOf(shownPhrase(state, on)!);
        const next = all[at + by];
        return next ? { looked: { ...state.looked, [on]: next.id } } : {};
    }),
    wipe: (id) => set((state) => ({ phrases: state.phrases.map((phrase) => (phrase.id === id ? { ...phrase, wiped: true } : phrase)), aside: state.aside.filter((phrase) => phrase.id !== id) })),
    wipeAll: (ids, wiped) => set((state) => ({ phrases: state.phrases.map((phrase) => (ids.includes(phrase.id) ? { ...phrase, wiped } : phrase)) })),
    retime: (ids, ticksPerMs) => set((state) => ({
        phrases: state.phrases.map((phrase) => {
            if (!ids.includes(phrase.id) || phrase.ticksPerMs === ticksPerMs) return phrase;
            const to = (tick: number) => Math.round((tick * ticksPerMs) / phrase.ticksPerMs);
            return { ...phrase, ticksPerMs, notes: phrase.notes.map((note) => ({ ...note, tick: to(note.tick), durTick: Math.max(1, to(note.durTick)) })), ...(phrase.strips && { strips: moved(phrase.strips, to) }) };
        }),
    })),
    pace: (ids, { tempos, tickAt }, since, room, at) => set((state) => ({
        phrases: state.phrases.map((phrase) => {
            if (!ids.includes(phrase.id)) return phrase;
            const began = phrase.startedAt - since;
            const to = (tick: number) => tickAt(began + tick / phrase.ticksPerMs) - tickAt(began);
            const notes = phrase.notes.map((note) => {
                const tick = to(note.tick);
                return { ...note, tick, durTick: Math.max(1, to(note.tick + note.durTick) - tick) };
            });
            // What is still held is counted from the start until it is let go, which is about now.
            const held = isDown(phrase) ? ticksAt(phrase, at) : 0;
            const [was, is] = held ? [held, to(held)] : [endOf(phrase), endOf({ ...phrase, notes })];
            return { ...phrase, notes, room, pace: tempos, ticksPerMs: was ? (phrase.ticksPerMs * is) / was : phrase.ticksPerMs, ...(phrase.strips && { strips: moved(phrase.strips, to) }) };
        }),
    })),
    setKept: (id, kept, how) => set((state) => ({
        phrases: state.phrases.map((phrase) => (phrase.id === id ? { ...phrase, keeping: false, kept, ...how } : phrase)),
        // Taken out again, it is no longer the one looked at.
        looked: Object.fromEntries(Object.entries(state.looked).filter(([, looked]) => kept || looked !== id)),
    })),
    again: (phrase) => set((state) => {
        const { [phrase.on]: _looked, ...looked } = state.looked;
        // The same one twice is the one that is there, brought to the front.
        const phrases = state.phrases.filter((one) => one.kept || one.at !== phrase.at || one.on !== phrase.on);
        return { looked, phrases: latest([...phrases, { ...phrase, id: ++lastId }]) };
    }),
    bring: (phrases) => set((state) => ({ phrases: latest([...phrases.map((phrase) => ({ ...phrase, id: ++lastId })), ...state.phrases]) })),
    clear: () => set({ phrases: [], aside: [], looked: {}, pedals: {}, stand: {} }),
}));

/** The phrases played on an instrument that are not in the song yet, the latest last. */
export function wetPhrases(phrases: readonly Phrase[], on: string): Phrase[] {
    return phrases.filter((phrase) => phrase.on === on && !phrase.kept && !phrase.wiped);
}

/**
 * The phrase to show in the lane of the instrument `on`: the one looked at, or the latest as long as nothing later was
 * kept or wiped. One that undo took out of the song is out of sight too, or the next Play would bring it back.
 */
export function shownPhrase(state: Pick<InkState, 'phrases' | 'looked'>, on: string): Phrase | null {
    const mine = state.phrases.filter((phrase) => phrase.on === on);
    const looked = mine.find((phrase) => state.looked[on] === phrase.id && !phrase.kept && !phrase.wiped);
    const last = mine.at(-1);
    return looked ?? (last && !last.kept && !last.wiped && !last.made ? last : null);
}

/** The instruments that were played, by the keys or by a hand on them, and have something to be kept, in that order. */
export const playedOn = (ink: Pick<InkState, 'phrases' | 'looked'>): string[] => [...new Set(ink.phrases.map((phrase) => phrase.on))].filter((on) => shownPhrase(ink, on));

/** Those of them that the song takes: what goes into a loop stays there. */
export const playedForSong = (ink: Pick<InkState, 'phrases' | 'looked'>): string[] => playedOn(ink).filter((on) => !shownPhrase(ink, on)?.looped);

/** When a phrase was over, or `at` while it still sounds. */
export const phraseEnd = (phrase: Phrase, at: number): number => (isDown(phrase) ? at : phrase.startedAt + endOf(phrase) / phrase.ticksPerMs);

/** A phrase whose held notes are as long as they are held now: put on the beat, they stay so. */
const soFar = (phrase: Phrase, at: number): Phrase => (isDown(phrase) ? { ...phrase, notes: phrase.notes.map((note) => (note.down ? { ...ended(note), durTick: Math.max(1, ticksAt(phrase, at) - note.tick) } : note)) } : phrase);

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
    return from + lengthOfRound(a) <= to || to + lengthOfRound(b) <= from;
};

/** The highest layer there is there: clips on one layer are all heard, and those under it are not. */
export function heardLayer(track: ArrangementTrack, from: number, to: number): number {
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

/** How long the bars from `from` on are that `ticks` fill. */
const wholeBars = (tb: Timebase, from: number, ticks: number): number => barEnd(tb, barStart(tb, from) + ticks) - barStart(tb, from);

/**
 * What was played along, or inside a clip, goes into the clips it was played over, so that all
 * that was heard together stays, and into new ones of whole bars between them.
 * The rest becomes one clip from the playhead on. What a count-in at the
 * song's start let sound early is on its first beat.
 */
function landings(phrase: Phrase, clips: readonly ArrangementClip[], tb: Timebase, at: number): Landing[] {
    // A sound is a clip of its own, as long as it is.
    if (phrase.take && phrase.along) return [{ from: phrase.startTick, to: phrase.startTick + phraseTicks(phrase, at), notes: [] }];
    const placed = (from: number) => phrase.notes.map((note) => {
        const tick = Math.max(0, from + note.tick);
        const end = from + note.tick + (note.down ? ticksAt(phrase, at) - note.tick : note.durTick);
        return { ...ended(note), tick, durTick: Math.max(1, end - tick) };
    });
    if (!phrase.along && !phrase.inside) {
        // Its place is only where the playhead stood: with no room there, it goes on after what is.
        let from = phrase.room ?? phrase.startTick;
        const long = phraseTicks(phrase, at);
        /** Whole bars from where it begins. */
        const sizeAt = (tick: number) => (phrase.take ? long : wholeBars(tb, tick, long));
        for (const clip of [...clips].sort((a, b) => a.startTick - b.startTick)) {
            if (clip.startTick < from + sizeAt(from) && from < clipEnd(clip)) from = barEnd(tb, clipEnd(clip));
        }
        return [{ from, to: from + sizeAt(from), notes: placed(from) }];
    }
    const found: Landing[] = [];
    const { ticksPerBar } = meterAt(tb, phrase.startTick);
    const until = phrase.startTick + phraseTicks(phrase, at);
    const last = until + meterAt(tb, until).ticksPerBar;
    const heard = clips.filter((clip) => !clip.mute && clipEnd(clip) > phrase.startTick - ticksPerBar && clip.startTick < last);
    const place = (tick: number) => {
        const clip = clipToJoin(heard, tick);
        const before = heard.map(clipEnd).filter((end) => end <= tick);
        const next = Math.min(...heard.map((item) => item.startTick).filter((start) => start > tick));
        const landing = found.find((item) => (clip ? item.clip === clip : !item.clip && !before.some((end) => end > item.from)));
        return { clip, before, next, landing };
    };
    const early = Math.min(EARLY_MS * phrase.ticksPerMs, ticksPerBar / 32);
    const struck = placed(phrase.startTick);
    for (let note of struck) {
        let { clip, before, next, landing } = place(note.tick);
        // Struck a little before a clip, its next round or the first bar of a new one begins, it is the first
        // note there, as the hand meant it: left where it was it would end there, and hardly be heard.
        const begins = clip ? roundAt(clip, note.tick).to : Math.min(next, landing ? Infinity : barEnd(tb, barStart(tb, note.tick) + 1));
        const over = note.tick + note.durTick - begins;
        const goesOn = () => struck.some((other) => other.tick >= begins) && !struck.some((other) => other.pitch === note.pitch && other.tick >= begins && other.tick <= begins + early);
        if (begins - note.tick <= early && (over > begins - note.tick || goesOn())) {
            note = { ...note, tick: begins, durTick: over > 0 ? over : note.durTick };
            ({ clip, before, next, landing } = place(begins));
        }
        const end = barEnd(tb, note.tick + note.durTick);
        if (landing) {
            landing.notes.push(note);
            if (!clip) landing.to = Math.max(landing.to, Math.min(end, next));
        } else if (clip) found.push({ clip, from: clip.startTick, to: clipEnd(clip), notes: [note] });
        else found.push({ from: Math.max(barStart(tb, note.tick), ...before), to: Math.min(end, next), notes: [note] });
    }
    return found;
}

/** Where there is room on all these tracks, if one of them has a clip after `tick`. */
export function roomOnAll(trackIds: readonly string[], tick: number): number | undefined {
    const { arrangement } = useArrangementStore.getState();
    const ends = (arrangement?.tracks ?? []).flatMap((track) => (trackIds.includes(track.id ?? track.ref) ? track.clips.map(clipEnd) : []));
    const last = Math.max(...ends);
    return arrangement && last > tick ? barEnd(timebase(arrangement), last) : undefined;
}

/** From where to where a phrase goes when it is kept, and where its first note is. */
export function phraseWindow(phrase: Phrase, track: Pick<ArrangementTrack, 'clips'> | undefined, tb: Timebase, at = phrase.startedAt): { from: number; to: number; notesAt: number } {
    const found = landings(phrase, track?.clips ?? [], tb, at);
    const from = Math.min(...found.map((landing) => landing.from));
    return { from, to: Math.max(...found.map((landing) => landing.to)), notesAt: phrase.along || phrase.inside ? phrase.startTick : from };
}

/** From where to where what was played is heard once it is kept: the phrase itself, not the clip it makes or joins. */
export function phraseLies(phrase: Phrase, track: Pick<ArrangementTrack, 'clips'> | undefined, tb: Timebase, at = phrase.startedAt): [from: number, to: number] {
    const { notesAt } = phraseWindow(phrase, track, tb, at);
    return [notesAt, notesAt + phraseTicks(phrase, at)];
}

/** The phrase in the song on `trackId`, one step of undo. */
export function phraseEdit(arrangement: Arrangement, trackId: string, phrase: Phrase, tb: Timebase, at: number, mintId: (prefix: string) => string): OpResult {
    const track = arrangement.tracks.find((item) => (item.id ?? item.ref) === trackId);
    if (!track) return { verbs: [], rejected: `no track "${trackId}"` };
    const verbs: Verb[] = [];
    let now = arrangement;
    const put = (more: Verb[]) => { verbs.push(...more); now = applyVerbs(now, more).next; };
    const selectedClipIds: string[] = [];
    const selectedNoteIds: string[] = [];
    const gaveWay: GaveWay[] = [];
    const bent: Bent[] = [];
    let turnedTempo: TurnedTempo | undefined;
    const found = landings(phrase, track.clips, tb, at);
    const begins = phrase.along || phrase.inside ? phrase.startTick : found[0]?.from ?? 0;
    const ends = begins + Math.max(phraseTicks(phrase, at), ...STRIPS.map((strip) => phrase.strips?.[strip]?.at(-1)?.tick ?? 0));
    /** What of the phrase lies from `from` to `to` in the song, whose tick `origin` is the first of the notes there. */
    const stretch = (from: number, to: number, origin: number) => {
        const [first, last] = [Math.max(from, begins), Math.min(to, ends)];
        return { from: first - begins, to: last - begins, at: first - origin };
    };
    // Behind all there is, the song goes at the tempo this was played at. Among other things it is on their beat.
    if (phrase.pace && !phrase.along && !phrase.inside && arrangement.tracks.every(({ clips }) => clips.every((clip) => clipEnd(clip) <= begins))) {
        const { tempos = [{ tick: 0, bpm: arrangement.tempoBpm }] } = arrangement;
        const earlier = tempos.filter(({ tick }) => tick < begins);
        // One that was on its way to another tempo comes as far as it would have.
        if (earlier.at(-1)?.glide && earlier.length < tempos.length && earlier.at(-1)!.tick < begins - 1) earlier.push({ tick: begins - 1, bpm: tempoAt(arrangement, begins - 1) });
        put([{ kind: 'setTempos', tempos: [...earlier, ...phrase.pace.map(({ tick, bpm }) => ({ tick: begins + tick, bpm }))] }]);
        turnedTempo = { before: tempos, after: now.tempos ?? [{ tick: 0, bpm: now.tempoBpm }] };
    }
    for (const { clip, from, to, notes } of found) {
        const source = clip && now.sources?.[clip.sourceId];
        if (clip && source?.kind === 'midi') {
            // A copy that shares its notes with others gets its own: each note is heard where it was played.
            const shared = now.tracks.some((item) => item.clips.some((other) => other.id !== clip.id && other.sourceId === source.id && !apart(clip, other)));
            if (shared) put(ownNotes(source, clip, mintId));
            // Played over a loop it is part of the round, and comes again with it.
            const drawn = drawNotes(now, clip.id!, notes.map((note) => ({
                tick: tickInSource(clip, note.tick), durTick: Math.min(note.durTick, roundAt(clip, note.tick).to - note.tick), pitch: note.pitch, vel: note.vel,
            })), mintId);
            const own = now.tracks.flatMap((item) => item.clips).find((item) => item.id === clip.id)!.sourceId;
            const there = () => { const source = now.sources![own]!; return source.kind === 'midi' ? source.notes : []; };
            const were = there();
            put(drawn.verbs);
            const are = new Map(there().map((note) => [note.id, note]));
            for (const before of were) if (are.get(before.id) !== before) gaveWay.push({ sourceId: own, before, after: are.get(before.id) });
            const lines = stripsWritten(source, phrase.strips, roundsOf(clip).map((round) => stretch(round.from, round.to, round.origin - (clip.sourceStart ?? 0))));
            for (const [strip, points] of Object.entries(lines) as [Strip, NonNullable<StripLines[Strip]>][]) {
                bent.push({ sourceId: own, strip, before: source[strip], after: points });
                put([{ kind: 'setSourceStrip', sourceId: own, strip, points }]);
            }
            selectedNoteIds.push(...drawn.selectedNoteIds ?? []);
            selectedClipIds.push(clip.id!);
            continue;
        }
        const written = notes.map((note) => ({ id: mintId('note'), tick: note.tick - from, durTick: note.durTick, pitch: note.pitch, vel: note.vel }));
        selectedNoteIds.push(...written.map((note) => note.id));
        const sourceId = mintId('src:midi');
        const clipId = mintId('clip');
        const name = track.name ?? 'Clip';
        const layer = heardLayer(track, from, to);
        put([
            { kind: 'addSource', source: { id: sourceId, kind: 'midi', name, notes: written, lengthTick: to - from, ...begun(phrase.strips, stretch(from, to, from)) } },
            { kind: 'addClip', trackId, clip: { id: clipId, sourceId, startTick: from, lengthTick: to - from, ...(layer ? { layerIndex: layer } : {}) } },
        ]);
        selectedClipIds.push(clipId);
    }
    return { verbs: [{ kind: 'compound', verbs }], selectedClipIds, selectedNoteIds, gaveWay, bent, turnedTempo };
}

/** The tempo of the song that what a microphone heard was sung to, asked as it ends: 0 where nothing kept time, or the tempo was moved meanwhile. */
export function tempoSungTo(phrase: Phrase): number {
    const { arrangement } = useArrangementStore.getState();
    if (!arrangement || !phrase.along) return 0;
    const own = laneOf(phrase.on);
    const bpm = tempoPlayedTo(phrase.startTick, phrase.startTick + endOf(phrase), typeof own === 'string' ? own : undefined);
    const began = (phrase.ticksPerMs * 60_000) / (arrangement.ppq ?? PPQ);
    return Math.abs(began - bpm) < 0.001 ? bpm : 0;
}

/** Keep what a microphone heard: a sound of the song, on the microphone's own track. */
async function keepSound(phrase: Phrase, take: Take, on: string | OpenLane | undefined, choose: boolean, over: boolean): Promise<void> {
    const { turned, setKept } = useInk.getState();
    // Pressed while it still sounds, it is kept as far as it goes, and what comes now is the next.
    take.stop();
    turned(phrase.id, { keeping: true });
    const { arrangement, mintId } = useArrangementStore.getState();
    const track = arrangement?.tracks.find((item) => (item.id ?? item.ref) === on);
    const name = (typeof on === 'object' ? on.name : track?.name) || 'Sound';
    const { from, to } = phraseWindow(phrase, track, timebase(arrangement ?? { tempoBpm: 120 }));
    const lies = track?.clips.some((clip) => clip.startTick < to && from < clipEnd(clip));
    const file = new File([writeWav(take.sound(), take.rate) as Uint8Array<ArrayBuffer>], `${name}.wav`, { type: 'audio/wav' });
    const { clipIds, problems } = await dropSounds(() => {
        const { trackId, verbs } = laneTrack(on, mintId);
        return { trackIds: [trackId], verbs };
    }, from, [{ file, name, lead: take.lead, layer: lies ? heardLayer(track!, from, to) + (over ? 1 : 0) : 0, bpm: phrase.bpm ?? tempoSungTo(phrase) }]);
    if (clipIds.length) {
        setKept(phrase.id, true, { made: clipIds, lies: [from, to], meant: choose });
        if (choose) chooseKept(phrase, clipIds);
        return;
    }
    turned(phrase.id, { keeping: false });
    if (problems.length) useArrangementStore.setState({ transportError: problems.join('; ') });
}

interface Keeping {
    /** Its held notes end then. */
    at?: number;
    /** It is chosen, as when a hand kept it, or `too`, beside what is chosen. */
    choose?: boolean | 'too';
    /** A take that was recorded is heard in place of what lies there. Else both are. */
    over?: boolean;
}

/** Keep a phrase: its ink dries into its track, which an instrument that has none gets with it. A sound takes a moment. */
export async function keepPhrase(phrase: Phrase, on: string | OpenLane | undefined, { at = performance.now(), choose = true, over = false }: Keeping = {}): Promise<void> {
    if (phrase.keeping) return;
    if (phrase.take) return keepSound(phrase, phrase.take, on, choose !== false, over);
    const { mintId } = useArrangementStore.getState();
    const { song, trackId, verbs } = laneTrack(on, mintId);
    const tb = timebase(song);
    const made = phraseEdit(song, trackId, asKept(soFar(phrase, at), tb.ppq), tb, at, mintId);
    if (!made.selectedNoteIds) return;
    const lies = phraseLies(phrase, song.tracks.find((track) => (track.id ?? track.ref) === trackId), tb, at);
    // One step under one name, whether or not a track came with it.
    useHistoryStore.getState().begin('Keep what was played', 'arrangement');
    try {
        useArrangementStore.getState().apply([{ kind: 'compound', verbs: [...verbs, ...made.verbs] }]);
    } finally {
        useHistoryStore.getState().commit();
    }
    useInk.getState().setKept(phrase.id, true, { made: made.selectedNoteIds, gaveWay: made.gaveWay, bent: made.bent, turnedTempo: made.turnedTempo, lies, meant: choose !== false });
    if (choose) chooseKept(phrase, made.selectedClipIds, choose === 'too');
}

/** What a hand kept is chosen, so that the next word or key is about it: again, in time, louder. Inside a clip the clip is open already. */
function chooseKept(phrase: Phrase, clipIds: readonly string[] = [], too = false): void {
    if (phrase.inside || !clipIds.length) return;
    const { viewports, setSelection } = useEditingContextStore.getState();
    setSelection('arrangement', { clipIds: [...new Set([...(too ? viewports.arrangement.selection.clipIds : []), ...clipIds])] });
}

/** Keep what was played last, wherever it belongs, if it went on after `since`. Whether there was something to keep. */
export function keepLatest(since = -Infinity): boolean {
    const state = useInk.getState();
    const last = state.phrases.at(-1);
    const phrase = last && shownPhrase(state, last.on);
    if (!phrase || !laneOf(phrase.on) || phraseEnd(phrase, performance.now()) < since) return false;
    // Both hands of a split keyboard, and both sounds of a layer, are one performance.
    const along = phrase.take ? [] : state.phrases.filter((other) => other !== phrase && !other.take && other.node === phrase.node && other.along === phrase.along
        && other.startedAt <= phraseEnd(phrase, performance.now()) && phraseEnd(other, performance.now()) >= phrase.startedAt && shownPhrase(state, other.on) === other);
    const history = useHistoryStore.getState();
    history.begin('Keep what was played', 'arrangement');
    try {
        for (const one of [phrase, ...along]) void keepPhrase(one, laneOf(one.on), { choose: one === phrase || 'too' });
    } finally {
        history.commit();
    }
    return true;
}
