/**
 * L right after something was played closes the loop around it, as the pedal of
 * a looper does: nothing was started before, and the beat goes on.
 *
 * - **While the song plays** the loop is the bars that were played. A hand is
 *   seldom on the spot: a little early, the round is played to its end; late,
 *   the song goes back by whole rounds, so that no beat is lost, and what was
 *   struck meanwhile is the beginning of the next round.
 * - **While a loop runs** what was played over it is another layer of it. With
 *   the timeline open each round goes into the song by itself; with the canvas
 *   alone L puts the last round there, and the loop goes on.
 * - **While it stands** the first beat somebody plays sets the tempo: from the
 *   first stroke to L is one, two, four or more bars. With something in the
 *   song already its tempo stays, and so does the one it shares with others
 *   (Ableton Link, a drum machine), and the loop is whole bars of it. It plays at
 *   once when L comes in the rhythm, and is only laid down when it comes later.
 *
 * All of it is one step of undo.
 */

import { tempoIsShared } from '../core/coreClock';
import { useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useHistoryStore } from '../store/historyStore';
import { laneOf, type OpenLane } from './beginSong';
import { chosenInSongAt } from './chosen';
import { EARLY_MS, keepPhrase, phraseEnd, phraseWindow, shownPhrase, useInk, type InkNote, type Phrase } from './ink';
import { lanesInSight, loopAt, playFrom, type Loop } from './playInk';
import { DEFAULT_PPQ, timebase } from './time';

/** A hand on L this late still means the beat that has just gone by, and what began there is heard at once. */
const LATE_MS = 150;
/** Two strokes on one drum this near to each other are one stroke, in two rounds. */
const SAME_MS = 100;
/** L comes in the rhythm of what was played up to this long after its last stroke. */
const RHYTHM_MS = 2000;
/** What is over sooner than this is no beat to loop. */
const LEAST_MS = 700;
/** Where the first beat may be two tempos, one twice the other, it is the one nearer to this, or to the one somebody set. */
const USUAL_BPM = 105;
const FASTEST_BPM = 190;

type Strokes = readonly Pick<InkNote, 'tick' | 'pitch'>[];

/** The bars from the first stroke to the last, or to the bar line that is nearest to `now` when L comes before that. */
export function barsPlayed(strokes: Strokes, now: number, bar: number, perMs: number): [from: number, to: number] {
    const early = EARLY_MS * perMs;
    const ticks = strokes.map(({ tick }) => tick + early);
    const barOf = (tick: number) => Math.floor(tick / bar) * bar;
    const from = barOf(Math.min(...ticks));
    const last = barOf(Math.max(...ticks));
    // One stroke on the next one is where a beat ends, not a bar of it.
    const ends = last > from && ticks.every((tick) => tick < last || tick - early - last < SAME_MS * perMs);
    return [from, Math.min(ends ? last : last + bar, Math.max(from + bar, Math.round(now / bar) * bar))];
}

/**
 * How long the first beat is that begins at 0 and was closed at `closed`, all in
 * milliseconds: to the stroke that goes with the key, when that is the first one
 * again, or to the key.
 */
export function beatLength(strokes: readonly { ms: number; pitch: number }[], closed: number): number {
    const first = strokes.filter(({ ms }) => ms < EARLY_MS).map(({ pitch }) => pitch);
    const again = strokes.filter(({ ms, pitch }) => closed - ms < SAME_MS && ms > LEAST_MS && first.includes(pitch));
    return again.length ? Math.min(...again.map(({ ms }) => ms)) : closed;
}

/**
 * The tempo at which `ms` milliseconds are one, two, four or more bars of so many beats: the one a hand
 * most likely means. Half a bar or less only where a whole one would be a tempo nobody plays.
 */
export function tempoOf(ms: number, beatsPerBar: number, tempo: number): { bpm: number; bars: number } {
    const one = (beatsPerBar * 60_000) / ms;
    const meant = Math.abs(tempo - 120) < 0.01 ? USUAL_BPM : tempo;
    const doubled = Math.round(Math.log2(meant / one));
    const bars = 2 ** (one > FASTEST_BPM ? doubled : Math.max(0, doubled));
    const bpm = one * bars;
    // The beat fills its bars exactly, so nothing is lost with a number that has no fraction.
    return { bpm: Math.abs(tempo / bpm - 1) < 0.008 ? tempo : Math.round(bpm), bars };
}

/** The strokes as one round of `length`: what is struck for the next one comes round, and is left out where it is already. */
export function oneRound(notes: readonly InkNote[], length: number, perMs: number): InkNote[] {
    const early = EARLY_MS * perMs;
    const round: InkNote[] = [];
    for (const { down: _down, early: _early, ...note } of notes) {
        const rounds = Math.max(0, Math.floor((note.tick + early) / length));
        const tick = Math.max(0, Math.round(note.tick - rounds * length));
        if (rounds && round.some((other) => other.pitch === note.pitch && Math.abs(other.tick - tick) < SAME_MS * perMs)) continue;
        round.push({ ...note, tick, durTick: Math.max(1, Math.min(Math.round(note.durTick), length - tick)) });
    }
    return round.sort((a, b) => a.tick - b.tick);
}

interface Played { phrase: Phrase; on: string | OpenLane }

/** Whether nobody has done anything with a phrase yet. */
const fresh = ({ kept, wiped, looped, inside, keeping }: Phrase) => !kept && !wiped && !looped && !inside && !keeping;

/** What was played last, with what was played on other instruments along with it. */
function played(at: number): Played[] {
    const ink = useInk.getState();
    const last = ink.phrases.at(-1);
    if (!last || !fresh(last) || phraseEnd(last, at) < chosenInSongAt()) return [];
    return [...new Set(ink.phrases.map((phrase) => phrase.on))].flatMap((instrument) => {
        const phrase = shownPhrase(ink, instrument);
        const on = phrase && fresh(phrase) && phrase.along === last.along && phraseEnd(phrase, at) >= last.startedAt ? laneOf(instrument) : undefined;
        return on ? [{ phrase: phrase!, on }] : [];
    });
}

/** Put it into the song, with the loop around it and at that tempo, as one step. A sound takes a moment. */
function layDown(all: readonly Played[], at: number, [from, to]: readonly [number, number], bpm?: number): Promise<void>[] {
    const history = useHistoryStore.getState();
    history.begin('Loop what was played', 'arrangement');
    try {
        const kept = all.map(({ phrase, on }) => keepPhrase(phrase, on, { at, choose: false }));
        const { arrangement, apply, mintId, setTempo } = useArrangementStore.getState();
        if (bpm !== undefined) setTempo(bpm);
        const loop = arrangement?.locations?.find((location) => location.kind === 'loop');
        apply([{ kind: 'setLoopRange', location: { id: loop?.id ?? mintId('location'), name: loop?.name ?? 'Loop', kind: 'loop', startTick: from, endTick: to } }]);
        return kept;
    } finally {
        history.commit();
        // With nothing chosen, L again is about this loop.
        useEditingContextStore.getState().setSelection('arrangement', { clipIds: [], noteIds: [], timeRange: null });
        useArrangementStore.getState().setLoopEnabled(true);
    }
}

/** Close the loop around what was played along with the song. */
function closeAlong(all: readonly Played[], at: number): void {
    const { arrangement, isPlaying, currentTick } = useArrangementStore.getState();
    const { ticksPerBar } = timebase(arrangement!);
    const perMs = all[0]!.phrase.ticksPerMs;
    const now = isPlaying ? currentTick() - (performance.now() - at) * perMs : Infinity;
    const strokes = all.flatMap(({ phrase }) => (phrase.take
        ? [0, Math.max(0, (phraseEnd(phrase, at) - phrase.startedAt) * perMs - EARLY_MS * perMs - 1)].map((tick) => ({ tick: phrase.startTick + tick, pitch: -1 }))
        : phrase.notes.map(({ tick, pitch }) => ({ tick: phrase.startTick + tick, pitch }))));
    const [from, to] = barsPlayed(strokes, now, ticksPerBar, perMs);
    const inRound = all.map(({ phrase, on }) => ({
        on,
        phrase: phrase.take ? phrase : { ...phrase, startTick: from, notes: oneRound(until(phrase, at).map((note) => ({ ...note, tick: phrase.startTick + note.tick - from })), to - from, perMs) },
    }));
    // Somebody who strikes the next round's first beat plays it: it is not heard twice.
    const plays = strokes.some(({ tick }) => tick >= to - EARLY_MS * perMs);
    const close = () => {
        void Promise.allSettled(layDown(inRound, at, [from, to]));
        if (isPlaying) useArrangementStore.getState().comeRound(!plays && now - to < LATE_MS * perMs);
    };
    if (plays && now < to) setTimeout(close, (to - now) / perMs + 15);
    else close();
}

/** The notes of a phrase, those that are held until `at`. */
const until = (phrase: Phrase, at: number): InkNote[] => phrase.notes.map((note) => (note.down ? { ...note, durTick: Math.max(1, Math.round((at - phrase.startedAt) * phrase.ticksPerMs) - note.tick) } : note));

/** Close the loop around what was played while the song stands: the first beat there is sets the tempo. */
function closeFree(all: readonly Played[], at: number): boolean {
    const { arrangement } = useArrangementStore.getState();
    const { ppq = DEFAULT_PPQ, tempoBpm = 60_000 * all[0]!.phrase.ticksPerMs / DEFAULT_PPQ } = arrangement ?? {};
    const { ticksPerBar } = timebase(arrangement ?? { tempoBpm });
    const zero = Math.min(...all.map(({ phrase }) => phrase.startedAt));
    const strokes = all.flatMap(({ phrase }) => (phrase.take ? [{ ms: phraseEnd(phrase, at) - zero, pitch: -1 }] : phrase.notes.map(({ tick, pitch }) => ({ ms: phrase.startedAt - zero + tick / phrase.ticksPerMs, pitch }))));
    const last = Math.max(...strokes.map(({ ms }) => ms));
    const inTime = at - zero - last < RHYTHM_MS;
    const length = beatLength(strokes, at - zero);
    if (inTime && length < LEAST_MS) return false;

    const first = !arrangement?.tracks.some((track) => track.clips.length);
    // Others who play in time with this song have a tempo already: it stays, and the loop is whole bars of it.
    const free = first && inTime && !tempoIsShared();
    const perMs = (ppq * tempoBpm) / 60_000;
    const beat = free ? tempoOf(length, ticksPerBar / ppq, tempoBpm) : { bpm: tempoBpm, bars: Math.max(1, inTime ? Math.round((length * perMs) / ticksPerBar) : Math.ceil(((last + 1) * perMs) / ticksPerBar)) };
    // The beat fills its bars; in a song that has a tempo it stays as it was played.
    const once = beat.bars * ticksPerBar;
    const scale = free ? once / length : perMs;
    const long = Math.max(once, ticksPerBar);
    /** Less than a bar is heard as often as it takes to fill one. */
    const rounds = Array.from({ length: Math.round(long / once) }, (_, round) => round * once);
    const { phrase: main, on } = all.find(({ phrase }) => phrase.startedAt === zero)!;
    const track = arrangement?.tracks.find((item) => (item.id ?? item.ref) === on);
    const from = first ? Math.floor(main.startTick / ticksPerBar) * ticksPerBar : phraseWindow(main, track, ticksPerBar, at).from;
    const inRound = all.map(({ phrase, on: lane }) => {
        const ticks = (tick: number) => (tick / phrase.ticksPerMs) * scale;
        const begins = (phrase.startedAt - zero) * scale;
        return { on: lane, phrase: { ...phrase, along: true, startTick: phrase.take ? Math.round(from + begins) : from, ticksPerMs: scale, notes: rounds.flatMap((later) => oneRound(until(phrase, at).map((note) => ({ ...note, tick: begins + ticks(note.tick), durTick: ticks(note.durTick) })), once, scale).map((note) => ({ ...note, tick: note.tick + later }))) } };
    });
    // What was tried out before, in no time at all, stays where it is until somebody takes it.
    const ink = useInk.getState();
    if (first) for (const phrase of ink.phrases) if (!phrase.along && !all.some((one) => one.phrase.id === phrase.id)) ink.turned(phrase.id, { looped: true });
    const sounds = layDown(inRound, at, [from, from + long], beat.bpm === tempoBpm ? undefined : beat.bpm);
    if (!inTime) return true;
    if (free) window.dispatchEvent(new CustomEvent('openjammer:tap'));
    // Struck already, the first beat is not heard again.
    const go = () => { playFrom(from, { since: zero + length, late: length === at - zero }); };
    // A sound is on its way into the song for a moment.
    if (all.some(({ phrase }) => phrase.take)) void Promise.allSettled(sounds).then(go);
    else go();
    return true;
}

/** What was played over `loop` in the last round of it goes into it, as one step. Whether there was something. */
function layOver(loop: Loop, at: number): boolean {
    const chosenAt = chosenInSongAt();
    const { phrases, wipe } = useInk.getState();
    const over = phrases.filter((phrase) => phrase.along && fresh(phrase) && !phrase.made && phraseEnd(phrase, at) >= chosenAt);
    if (!over.length) return false;
    const perMs = over[0]!.ticksPerMs;
    const length = loop.endTick - loop.startTick;
    // A hand on L a little late still means the whole round.
    const since = at - length / perMs - LATE_MS;
    const now = useArrangementStore.getState().currentTick() - (performance.now() - at) * perMs;
    const history = useHistoryStore.getState();
    let laid = false;
    history.begin('Loop what was played', 'arrangement');
    try {
        for (const on of new Set(over.map((phrase) => phrase.on))) {
            const mine = over.filter((phrase) => phrase.on === on && phraseEnd(phrase, at) >= since);
            const last = mine.at(-1);
            if (!last) continue;
            laid = true;
            // The lane is looked for each time: what was laid before may have brought a track.
            if (last.take) {
                for (const phrase of mine) void keepPhrase(phrase, laneOf(on), { at, choose: false });
                continue;
            }
            // Each round is a phrase of its own: together they are one that goes round.
            const notes = oneRound(mine.flatMap((phrase) => until(phrase, at).flatMap((note) => {
                const tick = phrase.startTick + note.tick;
                const passed = now + (phrase.startedAt + note.tick / perMs - at) * perMs - tick;
                return phrase.startedAt + (note.tick + note.durTick) / perMs < since ? [] : [{ ...note, tick: tick - loop.startTick + (2 + Math.round(passed / length)) * length }];
            })), length, perMs);
            void keepPhrase({ ...last, startTick: loop.startTick, notes }, laneOf(on), { at, choose: false });
            for (const phrase of mine) if (phrase !== last) wipe(phrase.id);
        }
    } finally {
        history.commit();
    }
    return laid;
}

/** Close the loop around what was just played, with the hand on the key at `at`. Whether there was something. */
export function closeLoop(at = performance.now()): boolean {
    const { isPlaying, isRecording, currentTick } = useArrangementStore.getState();
    if (isRecording) return false;
    const loop = isPlaying ? loopAt(currentTick()) : undefined;
    if (loop) return !lanesInSight() && layOver(loop, at);
    const all = played(at);
    if (!all.length) return false;
    if (all[0]!.phrase.along) closeAlong(all, at);
    else if (isPlaying) return false;
    else return closeFree(all, at);
    return true;
}
