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
 * - **Said, not pressed** ("loop this"), it comes whenever the words were done. The
 *   tempo is then the one the strokes lie on best, and the loop begins to play.
 *
 * All of it is one step of undo.
 */

import { tempoIsShared } from '../core/coreClock';
import { songClock, tempoNow, useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useHistoryStore } from '../store/historyStore';
import { laneOf, type OpenLane } from './beginSong';
import { chosenInSongAt } from './chosen';
import { EARLY_MS, keepPhrase, phraseEnd, phraseWindow, shownPhrase, useInk, type InkNote, type Phrase } from './ink';
import { lanesInSight, loopAt, playFrom, type Loop } from './playInk';
import { moved, roundsWritten, written, type StripLines } from './strips';
import { barEnd, barStart, DEFAULT_PPQ, meterAt, timebase, type Timebase } from './time';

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
export function barsPlayed(strokes: Strokes, now: number, tb: Timebase, perMs: number): [from: number, to: number] {
    const early = EARLY_MS * perMs;
    const ticks = strokes.map(({ tick }) => tick + early);
    const from = barStart(tb, Math.min(...ticks));
    const last = barStart(tb, Math.max(...ticks));
    // One stroke on the next one is where a beat ends, not a bar of it.
    const ends = last > from && ticks.every((tick) => tick < last || tick - early - last < SAME_MS * perMs);
    const next = (line: number) => barEnd(tb, line + 1);
    if (now === Infinity) return [from, ends ? last : next(last)];
    const [before, behind] = [barStart(tb, now), next(barStart(tb, now))];
    return [from, Math.min(ends ? last : next(last), Math.max(next(from), now - before < behind - now ? before : behind))];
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

/** What a stroke counts for on the beat, and on the first, second and third sixteenth behind it: people play on the beat more than beside it. */
const OFF_BEAT = [0, 0.18, 0.06, 0.18];
/** The slowest and the fastest beat that is looked for in what was played. */
const HEARD_BPM = [60, FASTEST_BPM] as const;
/** A last stroke that comes this much of a beat behind the bar line, or before it, is on it. */
const ON_THE_LINE = 0.15;
/** What it counts against a beat that it closes in three bars, five or six, which people play less. */
const ODD = 0.05;
/** Strokes this near to each other are one, a chord that is rolled. */
const ROLLED_MS = 70;

/** How many bars it takes until a stroke `last` milliseconds in was played; one on the bar line is the end, not a bar of its own. */
const barsOf = (last: number, bpm: number, beatsPerBar: number): number => Math.max(1, Math.ceil(((last * bpm) / 60_000 - ON_THE_LINE) / beatsPerBar));

/**
 * The beat that strokes lie on best, the first of them on the one: its tempo and
 * how many bars it goes on for. Of two that fit, the one is meant that closes: from
 * the last stroke to the end of its bars is about as long as from one stroke to
 * another. That finds it, or its half or double, for nine in ten beats of two, four or
 * eight bars that are up to 25 ms off, and for seven in ten of three, five or six. Null where there are too few to tell.
 */
export function beatHeard(strokes: readonly { ms: number }[], beatsPerBar: number, tempo: number): { bpm: number; bars: number } | null {
    const all = strokes.map(({ ms }) => ms).sort((a, b) => a - b);
    const times = all.filter((ms, i) => i === 0 || ms - all[i - 1]! >= ROLLED_MS);
    const last = times.at(-1) ?? 0;
    if (times.length < 3 || last < LEAST_MS) return null;
    const pause = Math.max(...times.slice(1).map((ms, i) => ms - times[i]!));
    const meant = Math.abs(tempo - 120) < 0.01 ? USUAL_BPM : tempo;
    const barsAt = (bpm: number) => 2 ** Math.ceil(Math.log2(barsOf(last, bpm, beatsPerBar)));
    let best = { bpm: 0, worth: Infinity };
    for (let bpm = HEARD_BPM[0]; bpm <= HEARD_BPM[1]; bpm += 0.25) {
        const sixteenth = 15_000 / bpm;
        const off = times.slice(1).reduce((sum, ms) => {
            const place = Math.round(ms / sixteenth);
            return sum + Math.abs(ms / sixteenth - place) + OFF_BEAT[place % 4]!;
        }, 0) / (times.length - 1);
        const closesIn = (bars: number) => {
            const end = (bars * beatsPerBar * 60_000) / bpm - last;
            return end < ON_THE_LINE * 60_000 / bpm ? 0.03 : 0.1 * Math.min(2, Math.abs(Math.log2(end / pause)));
        };
        const closes = Math.min(closesIn(barsAt(bpm)), ODD + closesIn(barsOf(last, bpm, beatsPerBar)));
        const worth = off + 0.1 * Math.abs(Math.log2(bpm / meant)) + closes;
        if (worth < best.worth) best = { bpm, worth };
    }
    return { bpm: Math.abs(tempo / best.bpm - 1) < 0.008 ? tempo : Math.round(best.bpm), bars: barsAt(best.bpm) };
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

export interface Played { phrase: Phrase; on: string | OpenLane }

/** Whether nobody has done anything with a phrase yet. */
const fresh = ({ kept, wiped, looped, inside, keeping }: Phrase) => !kept && !wiped && !looped && !inside && !keeping;

/** What was played last and is not in the song yet, with what was played on other instruments along with it; only what began by `until`. */
export function freshlyPlayed(at: number, until = at): Played[] {
    const { phrases, looked } = useInk.getState();
    const ink = { looked, phrases: phrases.filter(({ startedAt }) => startedAt <= until) };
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
    const perMs = all[0]!.phrase.ticksPerMs;
    const now = isPlaying ? currentTick() - (performance.now() - at) * perMs : Infinity;
    const strokes = all.flatMap(({ phrase }) => (phrase.take
        ? [0, Math.max(0, (phraseEnd(phrase, at) - phrase.startedAt) * perMs - EARLY_MS * perMs - 1)].map((tick) => ({ tick: phrase.startTick + tick, pitch: -1 }))
        : phrase.notes.map(({ tick, pitch }) => ({ tick: phrase.startTick + tick, pitch }))));
    const [from, to] = barsPlayed(strokes, now, timebase(arrangement!), perMs);
    const inRound = all.map(({ phrase, on }) => ({
        on,
        phrase: phrase.take ? phrase : { ...phrase, startTick: from, notes: oneRound(heldUntil(phrase, at).map((note) => ({ ...note, tick: phrase.startTick + note.tick - from })), to - from, perMs), strips: written(null, phrase.strips, roundsWritten(phrase.startTick - from, phrase.startTick - from + lastTick(phrase, at), to - from)) },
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
/** How far a phrase goes, its held notes until `at`. */
const lastTick = (phrase: Phrase, at: number): number => Math.max(...heldUntil(phrase, at).map(({ tick, durTick }) => tick + durTick));
const heldUntil = (phrase: Phrase, at: number): InkNote[] => phrase.notes.map((note) => (note.down ? { ...note, durTick: Math.max(1, Math.round((at - phrase.startedAt) * phrase.ticksPerMs) - note.tick) } : note));

/** When each stroke came, in milliseconds from the first of them all. */
function strokesOf(all: readonly Played[], at: number): { ms: number; pitch: number }[] {
    const zero = Math.min(...all.map(({ phrase }) => phrase.startedAt));
    return all.flatMap(({ phrase }) => (phrase.take ? [{ ms: phraseEnd(phrase, at) - zero, pitch: -1 }] : phrase.notes.map(({ tick, pitch }) => ({ ms: phrase.startedAt - zero + tick / phrase.ticksPerMs, pitch }))));
}

/** The tempo and the bars of what was played while the song stood, where it may set them: in a song with nothing in it, that shares its tempo with nobody. */
export function roundHeard(all: readonly Played[], at: number): { bpm: number; bars: number } | null {
    const { arrangement } = useArrangementStore.getState();
    if (tempoIsShared() || arrangement?.tracks.some((track) => track.clips.length)) return null;
    const tempo = tempoNow() ?? (60_000 * all[0]!.phrase.ticksPerMs) / DEFAULT_PPQ;
    const { ticksPerBar, ppq } = timebase(arrangement ?? { ...songClock(), tempoBpm: tempo });
    return beatHeard(strokesOf(all, at), ticksPerBar / ppq, tempo);
}

/** What was played by hand last while the song stood. */
export interface RoundByHand {
    /** When its first stroke came. */
    since: number;
    bpm: number;
    /** The bars its beat closes in, and how many of them something was played in. */
    bars: number;
    played: number;
    /** Beats a bar. */
    beats: number;
    /** The phrases it is made of. */
    phrases: number[];
}

/** The round that was played by hand last while the song stood; in a song that has a tempo already it is whole bars of that. Null for what a microphone heard, or where no beat is found. */
export function roundByHand(at = performance.now()): RoundByHand | null {
    const all = freshlyPlayed(at);
    if (!all.length || all.some(({ phrase }) => phrase.along || phrase.take)) return null;
    const { arrangement } = useArrangementStore.getState();
    const { ticksPerBar, ppq } = timebase(arrangement ?? { tempoBpm: 120, ...songClock() });
    const beats = ticksPerBar / ppq;
    const last = Math.max(...strokesOf(all, at).map(({ ms }) => ms));
    const set = tempoIsShared() || arrangement?.tracks.some((track) => track.clips.length) ? tempoNow() : undefined;
    const heard = set ? { bpm: set, bars: barsOf(last, set, beats) } : roundHeard(all, at);
    return heard && { ...heard, played: barsOf(last, heard.bpm, beats), beats, since: Math.min(...all.map(({ phrase }) => phrase.startedAt)), phrases: all.map(({ phrase }) => phrase.id) };
}

/** Close the loop around what was played while the song stands: the first beat there is sets the tempo. */
function closeFree(all: readonly Played[], at: number, said: boolean): boolean {
    const { arrangement } = useArrangementStore.getState();
    const { ppq = DEFAULT_PPQ } = arrangement ?? {};
    const tempoBpm = tempoNow() ?? (60_000 * all[0]!.phrase.ticksPerMs) / DEFAULT_PPQ;
    const zero = Math.min(...all.map(({ phrase }) => phrase.startedAt));
    const { phrase: main, on } = all.find(({ phrase }) => phrase.startedAt === zero)!;
    const tb = timebase(arrangement ?? { tempoBpm });
    const { ticksPerBar } = meterAt(tb, main.startTick);
    const strokes = strokesOf(all, at);
    const last = Math.max(...strokes.map(({ ms }) => ms));
    const inTime = !said && at - zero - last < RHYTHM_MS;
    const first = !arrangement?.tracks.some((track) => track.clips.length);
    // Others who play in time with this song have a tempo already: it stays, and the loop is whole bars of it.
    const heard = said ? roundHeard(all, at) : null;
    const free = heard !== null || (first && inTime && !tempoIsShared());
    const length = heard ? (heard.bars * (ticksPerBar / ppq) * 60_000) / heard.bpm : beatLength(strokes, at - zero);
    if (inTime && length < LEAST_MS) return false;

    const perMs = (ppq * tempoBpm) / 60_000;
    const beat = heard ?? (free ? tempoOf(length, ticksPerBar / ppq, tempoBpm) : { bpm: tempoBpm, bars: Math.max(1, inTime ? Math.round((length * perMs) / ticksPerBar) : Math.ceil(((last + 1) * perMs) / ticksPerBar)) });
    // The beat fills its bars; in a song that has a tempo it stays as it was played.
    const once = beat.bars * ticksPerBar;
    const scale = free ? once / length : perMs;
    const long = Math.max(once, ticksPerBar);
    /** Less than a bar is heard as often as it takes to fill one. */
    const rounds = Array.from({ length: Math.round(long / once) }, (_, round) => round * once);
    const track = arrangement?.tracks.find((item) => (item.id ?? item.ref) === on);
    const from = first ? barStart(tb, main.startTick) : phraseWindow(main, track, tb, at).from;
    const inRound = all.map(({ phrase, on: lane }) => {
        const ticks = (tick: number) => (tick / phrase.ticksPerMs) * scale;
        const begins = (phrase.startedAt - zero) * scale;
        const strips = () => written(null, moved(phrase.strips, ticks), rounds.flatMap((later) => roundsWritten(begins, begins + ticks(lastTick(phrase, at)), once).map((stretch) => ({ ...stretch, at: stretch.at + later }))));
        return { on: lane, phrase: { ...phrase, along: true, startTick: phrase.take ? Math.round(from + begins) : from, ticksPerMs: scale, notes: rounds.flatMap((later) => oneRound(heldUntil(phrase, at).map((note) => ({ ...note, tick: begins + ticks(note.tick), durTick: ticks(note.durTick) })), once, scale).map((note) => ({ ...note, tick: note.tick + later }))), ...(!phrase.take && { strips: strips() }) } };
    });
    // What was tried out before, in no time at all, stays where it is until somebody takes it.
    const ink = useInk.getState();
    if (first) for (const phrase of ink.phrases) if (!phrase.along && !all.some((one) => one.phrase.id === phrase.id)) ink.turned(phrase.id, { looped: true });
    const sounds = layDown(inRound, at, [from, from + long], beat.bpm === tempoBpm ? undefined : beat.bpm);
    if (!inTime && !said) return true;
    if (free) window.dispatchEvent(new CustomEvent('openjammer:tap'));
    // Struck already, the first beat is not heard again.
    const go = () => { playFrom(from, said ? undefined : { since: zero + length, late: length === at - zero }); };
    // A sound is on its way into the song for a moment.
    if (all.some(({ phrase }) => phrase.take)) void Promise.allSettled(sounds).then(go);
    else go();
    return true;
}

/** What was played over `loop` in the last round of it goes into it, as one step. Whether there was something. */
function layOver(loop: Loop, at: number): boolean {
    const chosenAt = chosenInSongAt();
    const { phrases, wipe } = useInk.getState();
    const over = phrases.filter((phrase) => phrase.along && phrase.startedAt <= at && fresh(phrase) && !phrase.made && phraseEnd(phrase, at) >= chosenAt);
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
            const notes = oneRound(mine.flatMap((phrase) => heldUntil(phrase, at).flatMap((note) => {
                const tick = phrase.startTick + note.tick;
                const passed = now + (phrase.startedAt + note.tick / perMs - at) * perMs - tick;
                return phrase.startedAt + (note.tick + note.durTick) / perMs < since ? [] : [{ ...note, tick: tick - loop.startTick + (2 + Math.round(passed / length)) * length }];
            })), length, perMs);
            const strips = mine.reduce<StripLines>((under, phrase) => {
                const start = phrase.startTick - loop.startTick;
                return { ...under, ...written(under, phrase.strips, roundsWritten(start, start + lastTick(phrase, at), length)) };
            }, {});
            void keepPhrase({ ...last, startTick: loop.startTick, notes, strips }, laneOf(on), { at, choose: false });
            for (const phrase of mine) if (phrase !== last) wipe(phrase.id);
        }
    } finally {
        history.commit();
    }
    return laid;
}

/** Close the loop around what was just played, with the hand on the key at `at`, or in words that were `said` then: about what had begun by that time, at any time after it. Whether there was something. */
export function closeLoop(at = performance.now(), said?: number): boolean {
    const { isPlaying, isRecording, currentTick } = useArrangementStore.getState();
    if (isRecording) return false;
    const loop = isPlaying ? loopAt(currentTick()) : undefined;
    if (loop) return !lanesInSight() && layOver(loop, said ?? at);
    const all = freshlyPlayed(at, said);
    if (!all.length) return false;
    if (all[0]!.phrase.along) closeAlong(all, at);
    else if (isPlaying) return false;
    else return closeFree(all, at, said !== undefined);
    return true;
}
