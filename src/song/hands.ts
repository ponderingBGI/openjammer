/**
 * What the hands are playing at this moment, for everything that shows a
 * recording: the play button that is on, and, while the song stands still, a
 * playhead and a clock that go along with them. All that is played is recorded,
 * so nothing else has to be pressed.
 *
 * What is played is kept without Record (`ink.ts`). This makes it look like
 * what it is, and settles it once the hands rest:
 *
 * - **The first thing played sets the tempo**, in a song with nothing in it
 *   whose tempo nobody set. The song keeps that from then on.
 * - **Escape drops it**: what is played now, or was a moment ago, also where a
 *   loop took it into the song by itself. It can be had back.
 */

import { create } from 'zustand';
import { tempoIsShared } from '../core/coreClock';
import { toast } from 'sonner';
import { gestureOver, useArrangementStore } from '../store/arrangementStore';
import { registerHistoryDriver, useHistoryStore } from '../store/historyStore';
import { beginSong, laneOf } from './beginSong';
import { PHRASE_GAP_MS, keepLatest, phraseEnd, phraseWindow, useInk, type Phrase } from './ink';
import { beatHeard } from './loopInk';
import { eraseNotes } from './ops';
import { UNSET_BPM, followTempo, meanTempo, tempoIsSet } from './tempoSet';
import { paceOf, useTempoFollows, type Pace } from './tempoFollow';
import { DEFAULT_PPQ, timebase } from './time';
import type { Arrangement } from './types';
import { applyVerbs, type Verb } from './verbs';

/** Fewer strokes than this are somebody trying a sound, and say no tempo. */
const STROKES = 4;
/** Escape is about what was played up to so long ago. */
const JUST_MS = 20_000;
/** As little as this after a round of a loop belongs to what was played in that round. */
const TAIL_MS = 1_500;

interface Clock { from: number; since: number; ticksPerMs: number }

/** What is being played now: with a clock of its own while the song stands. */
export const useHands = create<{ playing: boolean; clock: Clock | null }>(() => ({ playing: false, clock: null }));

/** Where the hands are in a song that stands still; undefined while they rest or the song itself goes on. */
export function handsTick(now = performance.now()): number | undefined {
    const { clock } = useHands.getState();
    return clock ? clock.from + (now - clock.since) * clock.ticksPerMs : undefined;
}

/** Not what a microphone hears: a room is never silent, and Record is there to begin a take whatever goes on in it. */
const byHand = (phrase: Phrase) => !phrase.take && !phrase.wiped && !phrase.looped;
/** Until when a phrase may go on. */
const until = (phrase: Phrase, now: number) => (phrase.over ? -Infinity : phraseEnd(phrase, now) + PHRASE_GAP_MS);

/** The phrases that were played in one go with the last of them, while the song stood. */
function oneGo(): Phrase[] {
    const free = useInk.getState().phrases.filter((phrase) => byHand(phrase) && !phrase.along && !phrase.inside && !phrase.kept && !phrase.keeping);
    const last = free.at(-1);
    return last ? free.filter((phrase) => phrase.node === last.node && phrase.startTick === last.startTick && phraseEnd(phrase, performance.now()) >= last.startedAt - PHRASE_GAP_MS) : [];
}

/**
 * What was just played has a tempo of its own, slower and faster where the hands were: it stands on the beats of
 * that, and the song has it there once this is in it. Not where the song goes on beside it, or shares its tempo:
 * there is a beat already.
 */
function paced(all: readonly Phrase[], song: Arrangement | null): Pace | null {
    if (!useTempoFollows.getState().on || tempoIsShared()) return null;
    const since = Math.min(...all.map(({ startedAt }) => startedAt));
    const tb = timebase(song ?? { tempoBpm: UNSET_BPM });
    const at = Math.max(...all.map((phrase) => phraseWindow(phrase, song?.tracks.find((track) => (track.id ?? track.ref) === laneOf(phrase.on)), tb).notesAt));
    if (song?.tracks.some(({ clips }) => clips.some((clip) => clip.startTick + clip.lengthTick > at))) return null;
    const pace = paceOf(all.flatMap(({ startedAt, ticksPerMs, notes }) => notes.map(({ tick }) => startedAt - since + tick / ticksPerMs)), tb.ppq);
    if (pace) useInk.getState().pace(all.map(({ id }) => id), pace, since, at, performance.now());
    return pace;
}

/** The tempo what was just played has, where the song has none yet: the song gets it, and the notes stay as they were played. */
export function hearTempo(): void {
    const set = tempoIsSet();
    if (set && !useTempoFollows.getState().on) return;
    const all = oneGo().filter((phrase) => !phrase.pace);
    if (!all.length) return;
    const zero = Math.min(...all.map(({ startedAt }) => startedAt));
    const strokes = all.flatMap(({ startedAt, ticksPerMs, notes }) => notes.map(({ tick }) => ({ ms: startedAt - zero + tick / ticksPerMs })));
    if (strokes.length < STROKES) return;
    const song = useArrangementStore.getState().arrangement;
    const { ticksPerBar, ppq } = timebase(song ?? { tempoBpm: UNSET_BPM });
    const pace = paced(all, song);
    const beat = pace ? pace.tempos[0]! : beatHeard(strokes, ticksPerBar / ppq, UNSET_BPM);
    if (!beat || set) return;
    meanTempo();
    const ticksPerMs = (beat.bpm * (song?.ppq ?? DEFAULT_PPQ)) / 60_000;
    // Another instrument's part, not in the song yet, stays as fast as it was too.
    useInk.getState().retime(useInk.getState().phrases.filter((phrase) => !phrase.kept && !phrase.keeping && !phrase.pace).map(({ id }) => id), ticksPerMs);
    if (beat.bpm === UNSET_BPM) return;
    beginSong();
    const { setTempo, seek, playheadTick } = useArrangementStore.getState();
    setTempo(beat.bpm);
    // A patch without a song has a clock that ran on by itself: Play is about what was just played.
    if (!song) seek(playheadTick);
    window.dispatchEvent(new CustomEvent('openjammer:tap'));
}

/** Record, pressed while they play and its light is on for that: this is the take, and what comes now is another. Whether it was. */
export function endTake(): boolean {
    if (!useHands.getState().playing || useArrangementStore.getState().isRecording) return false;
    hearTempo();
    keepLatest();
    return true;
}

/**
 * Stop, pressed while they play and the song stands: it looks like a song that plays, and it stops like one. What was
 * played is there, for the next Play. Whether there was something to stop.
 */
export function stopHands(): boolean {
    const { playing, clock } = useHands.getState();
    if (!playing || !clock) return false;
    hearTempo();
    useInk.getState().end(useInk.getState().phrases.filter((phrase) => byHand(phrase) && !phrase.kept && !phrase.along).map(({ id }) => id), performance.now());
    return true;
}

/** Take out of the song what a phrase put there; the clip too, where nothing else is in it. */
function takeOut(phrases: readonly Phrase[]): void {
    const { arrangement, apply } = useArrangementStore.getState();
    if (!arrangement) return;
    const made = new Set(phrases.flatMap((phrase) => phrase.made ?? []));
    const holding = arrangement.tracks.flatMap((track) => track.clips).filter((clip) => {
        const source = arrangement.sources?.[clip.sourceId];
        return made.has(clip.id ?? '') || (source?.kind === 'midi' && source.notes.some((note) => made.has(note.id ?? '')));
    });
    const notes = eraseNotes(arrangement, { noteIds: [...made] }).verbs;
    let { next } = applyVerbs(arrangement, notes);
    // What made room for them is as it was, the latest first, unless somebody changed it since.
    for (const { sourceId, before, after } of [...phrases].reverse().flatMap(({ gaveWay }) => gaveWay ?? [])) {
        const source = next.sources?.[sourceId];
        if (source?.kind !== 'midi' || made.has(before.id ?? '')) continue;
        const is = source.notes.find(({ id }) => id === before.id);
        const [from, to] = [before.tick, before.tick + before.durTick];
        if (after ? !is || is.tick !== after.tick || is.durTick !== after.durTick : is) continue;
        if (source.notes.some((note) => note !== is && note.pitch === before.pitch && note.tick < to && from < note.tick + note.durTick)) continue;
        const verb: Verb = is ? { kind: 'editNote', noteId: before.id!, patch: { tick: from, durTick: before.durTick } } : { kind: 'addNote', sourceId, index: source.notes.length, note: before };
        notes.push(verb);
        ({ next } = applyVerbs(next, [verb]));
    }
    // So are the strips, all of them: without its notes what they wrote is only level.
    const lines = new Map<string, Verb & { kind: 'setSourceStrip' }>();
    for (const { sourceId, strip, before, after } of [...phrases].reverse().flatMap(({ bent }) => bent ?? [])) {
        const source = arrangement.sources?.[sourceId];
        const key = `${sourceId} ${strip}`;
        const is = lines.has(key) ? lines.get(key)!.points : source?.kind === 'midi' ? source[strip] : undefined;
        if (source?.kind === 'midi' && JSON.stringify(is ?? []) === JSON.stringify(after ?? [])) lines.set(key, { kind: 'setSourceStrip', sourceId, strip, points: before });
    }
    notes.push(...lines.values());
    // And the song goes at its tempo again, where the take had brought its own.
    let tempos = arrangement.tempos ?? [{ tick: 0, bpm: arrangement.tempoBpm }];
    const were = tempos;
    for (const { turnedTempo: turned } of [...phrases].reverse()) if (turned && JSON.stringify(turned.after) === JSON.stringify(tempos)) tempos = turned.before;
    if (tempos !== were) notes.push({ kind: 'setTempos', tempos });
    const { sources } = next;
    const empty = holding.flatMap((clip): Verb[] => {
        const source = sources?.[clip.sourceId];
        return clip.id && (made.has(clip.id) || (source?.kind === 'midi' && !source.notes.length)) ? [{ kind: 'removeClip', clipId: clip.id }] : [];
    });
    const verbs = [...notes, ...empty];
    if (verbs.length) apply([{ kind: 'compound', verbs }]);
}

/** What was played up to a moment ago and is still there. Of what undo took out there is nothing left to drop. */
const playedJustNow = (now: number) => useInk.getState().phrases.filter((phrase) => !phrase.wiped && !phrase.looped && !phrase.keeping && (phrase.kept ? !phrase.meant : !phrase.made) && now - phraseEnd(phrase, now) < JUST_MS);

export const canDrop = (): boolean => playedJustNow(performance.now()).length > 0;

/** Drop what is played now or was just played. Whether there was something. */
export function dropPlayed(now = performance.now()): boolean {
    const all = playedJustNow(now);
    // An edit waits for a drag to be over, and what is drawn goes with it.
    if (all.length && useArrangementStore.getState().isGestureOpen()) {
        void gestureOver().then(() => dropPlayed());
        return true;
    }
    const ends = (phrase: Phrase) => phraseEnd(phrase, now);
    const last = all.reduce<Phrase | undefined>((latest, phrase) => (latest && ends(latest) > ends(phrase) ? latest : phrase), undefined);
    if (!last) return false;
    const together = (one: Phrase) => all.filter((phrase) => phrase.kept === one.kept && phrase.startedAt <= ends(one) && ends(phrase) >= one.startedAt);
    let gone = together(last);
    const since = Math.min(...gone.map(({ startedAt }) => startedAt));
    if (!last.kept && ends(last) - since < TAIL_MS) {
        const round = all.filter((phrase) => phrase.kept && phrase.along && since - ends(phrase) < TAIL_MS).at(-1);
        if (round) gone = [...gone, ...together(round)];
    }
    const kept = gone.filter((phrase) => phrase.kept);
    const ids = gone.map(({ id }) => id);
    useInk.getState().wipeAll(ids, true);
    // A step of undo also where nothing was in the song yet.
    const history = useHistoryStore.getState();
    history.begin('Drop what was played', 'arrangement');
    try {
        if (kept.length) takeOut(kept);
        history.record([{ domain: 'ink', verb: { ids, wiped: true } }], [{ domain: 'ink', verb: { ids, wiped: false } }]);
    } finally {
        history.commit();
    }
    const edited = useHistoryStore.getState().entries.at(-1);
    settle();
    toast('Dropped what you played', {
        id: 'dropped',
        action: {
            label: 'Bring back',
            onClick: () => {
                const { entries, cursor, undo } = useHistoryStore.getState();
                if (entries[cursor - 1] === edited) undo();
                // Something was done since: what was played is drawn again, and goes in from there.
                else useInk.setState(({ phrases }) => ({ phrases: phrases.map((phrase) => (ids.includes(phrase.id) ? { ...phrase, wiped: false, kept: false, made: undefined } : phrase)) }));
            },
        },
    });
    return true;
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Until when they were waited for. */
let due = 0;
/** The phrase the clock goes along with: another hand that joins in does not move it. */
let leads: number | undefined;

/** Read again what is being played; `waited` is said once the time of the last one is up. */
function settle(waited = false): void {
    clearTimeout(timer);
    const now = performance.now();
    const { isPlaying, arrangement } = useArrangementStore.getState();
    const all = useInk.getState().phrases.filter((phrase) => byHand(phrase) && !phrase.keeping && (phrase.along ? isPlaying : !isPlaying && !phrase.kept));
    // One may be held while another has rested for long.
    const going = all.filter((phrase) => until(phrase, now) > (waited ? due : now));
    const was = useHands.getState();
    const last = going.at(-1);
    if (!last) {
        leads = undefined;
        if (!was.playing) return;
        useHands.setState({ playing: false, clock: null });
        if (all.length && !isPlaying) hearTempo();
        return;
    }
    // A key that is held is asked about again as it comes up.
    due = Math.max(...going.map((phrase) => until(phrase, now)));
    timer = setTimeout(() => settle(true), Math.max(50, due - now));
    if (last.along) {
        if (!was.playing || was.clock) useHands.setState({ playing: true, clock: null });
        return;
    }
    const lead = all.find(({ id }) => id === leads) ?? last;
    leads = lead.id;
    const on = laneOf(lead.on);
    const track = arrangement?.tracks.find((item) => (item.id ?? item.ref) === on);
    const from = phraseWindow(lead, track, timebase(arrangement ?? { tempoBpm: UNSET_BPM }), now).notesAt;
    const { clock } = was;
    if (clock && clock.from === from && clock.since === lead.startedAt && clock.ticksPerMs === lead.ticksPerMs) return;
    useHands.setState({ playing: true, clock: { from, since: lead.startedAt, ticksPerMs: lead.ticksPerMs } });
}

/** Follow the hands while a song is open. Returns what ends it. */
export function followPlaying(): () => void {
    const offs = [
        followTempo(),
        registerHistoryDriver((verbs) => { for (const item of verbs) if (item.domain === 'ink') useInk.getState().wipeAll(item.verb.ids, item.verb.wiped); if (verbs.some((item) => item.domain === 'ink' && !item.verb.wiped)) toast.dismiss('dropped'); }),
        useInk.subscribe(({ phrases }, before) => { if (phrases !== before.phrases) settle(); }),
        useArrangementStore.subscribe((state, before) => { if (state.isPlaying !== before.isPlaying) settle(); }),
    ];
    return () => {
        clearTimeout(timer);
        for (const off of offs) off();
        useHands.setState({ playing: false, clock: null });
    };
}
