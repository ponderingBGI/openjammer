/**
 * What the hands are playing at this moment, for everything that shows a
 * recording: the light of Record, and, while the song stands still, a playhead
 * and a clock that go along with them.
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
import { toast } from 'sonner';
import { useArrangementStore } from '../store/arrangementStore';
import { registerHistoryDriver, useHistoryStore } from '../store/historyStore';
import { beginSong, laneOf } from './beginSong';
import { PHRASE_GAP_MS, keepLatest, phraseEnd, phraseWindow, useInk, type Phrase } from './ink';
import { beatHeard } from './loopInk';
import { eraseNotes } from './ops';
import { UNSET_BPM, followTempo, meanTempo, tempoIsSet } from './tempoSet';
import { DEFAULT_PPQ, timebase } from './time';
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

const byHand = (phrase: Phrase) => !phrase.take && !phrase.wiped && !phrase.looped;
/** Until when a phrase may go on. */
const until = (phrase: Phrase, now: number) => phraseEnd(phrase, now) + PHRASE_GAP_MS;

/** The phrases that were played in one go with the last of them, while the song stood. */
function oneGo(): Phrase[] {
    const free = useInk.getState().phrases.filter((phrase) => byHand(phrase) && !phrase.along && !phrase.inside && !phrase.kept && !phrase.keeping);
    const last = free.at(-1);
    return last ? free.filter((phrase) => phrase.node === last.node && phrase.startTick === last.startTick && phraseEnd(phrase, performance.now()) >= last.startedAt - PHRASE_GAP_MS) : [];
}

/** The tempo what was just played has, where the song has none yet: the song gets it, and the notes stay as they were played. */
export function hearTempo(): void {
    if (tempoIsSet()) return;
    const all = oneGo();
    if (!all.length) return;
    const zero = Math.min(...all.map(({ startedAt }) => startedAt));
    const strokes = all.flatMap(({ startedAt, ticksPerMs, notes }) => notes.map(({ tick }) => ({ ms: startedAt - zero + tick / ticksPerMs })));
    if (strokes.length < STROKES) return;
    const song = useArrangementStore.getState().arrangement;
    const { ticksPerBar, ppq } = timebase(song ?? { tempoBpm: UNSET_BPM });
    const beat = beatHeard(strokes, ticksPerBar / ppq, UNSET_BPM);
    if (!beat) return;
    meanTempo();
    const ticksPerMs = (beat.bpm * (song?.ppq ?? DEFAULT_PPQ)) / 60_000;
    // Another instrument's part, not in the song yet, stays as fast as it was too.
    useInk.getState().retime(useInk.getState().phrases.filter(({ kept, keeping }) => !kept && !keeping).map(({ id }) => id), ticksPerMs);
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
    const { sources } = applyVerbs(arrangement, notes).next;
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
/** Until when the last of them was waited for. */
let due = 0;

/** Read again what is being played; `waited` is said once the time of the last one is up. */
function settle(waited = false): void {
    clearTimeout(timer);
    const now = performance.now();
    const { isPlaying, arrangement } = useArrangementStore.getState();
    const last = useInk.getState().phrases.filter((phrase) => byHand(phrase) && (phrase.along ? isPlaying : !isPlaying && !phrase.kept)).at(-1);
    const was = useHands.getState();
    if (!last || last.keeping || (last.kept && !last.along) || until(last, now) <= (waited ? due : now)) {
        if (!was.playing) return;
        useHands.setState({ playing: false, clock: null });
        if (last && !last.along) hearTempo();
        return;
    }
    // A key that is held is asked about again as it comes up.
    due = until(last, now);
    timer = setTimeout(() => settle(true), Math.max(50, due - now));
    if (last.along) {
        if (!was.playing || was.clock) useHands.setState({ playing: true, clock: null });
        return;
    }
    const on = laneOf(last.on);
    const track = arrangement?.tracks.find((item) => (item.id ?? item.ref) === on);
    const from = phraseWindow(last, track, timebase(arrangement ?? { tempoBpm: UNSET_BPM }), now).notesAt;
    const { clock } = was;
    if (clock && clock.from === from && clock.since === last.startedAt && clock.ticksPerMs === last.ticksPerMs) return;
    useHands.setState({ playing: true, clock: { from, since: last.startedAt, ticksPerMs: last.ticksPerMs } });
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
