/**
 * What is drawn in the timeline is heard. The phrases its lanes show go into
 * the song when it is played, and those played along with it before it comes
 * to them again: each round of a loop is heard in the next. Each is one step
 * of undo.
 *
 * Only while the timeline is open. What nobody sees is not put into the song:
 * on a stage, with the canvas alone, a loop stays as it is under any solo,
 * until L says that it belongs there (`loopInk.ts`).
 * A take of a microphone in a page is ink too, for its engine writes no files:
 * what was sung while the track was recorded is kept as the take ends, in sight
 * or not.
 * And not what a looper recorded, which is heard from there: a press still
 * puts it into the song.
 */

import { songOpening, useArrangementStore, type BeatGoingOn } from '../store/arrangementStore';
import { coversCanvas, useUiViewStore } from '../store/uiViewStore';
import { beginSong, laneOf, type OpenLane } from './beginSong';
import { inWebCore } from '../core/coreSwitch';
import { songsComing } from '../core/songsAlong';
import { EARLY_MS, keepPhrase, phraseLies, shownPhrase, useInk, type InkNote, type Phrase } from './ink';
import { hearTempo } from './hands';
import { ticksPerMsAt } from './tempoMap';
import { timebase } from './time';
import type { Location } from './types';

/** So long before a loop ends what was played in it is kept: the engine has it when the next round begins. */
const AHEAD_MS = 200;
/** A sound that is heard this soon after Play is waited for, for this long at most: keeping one takes a moment. */
const SOON_MS = 1000;

interface Shown {
    phrase: Phrase;
    on: string | OpenLane;
    /** From where to where it is heard once it is in the song. */
    lies: readonly [from: number, to: number];
}

/** Whether the lanes are there to show what is played. */
export function lanesInSight(): boolean {
    const { dockOpen, surface } = useUiViewStore.getState();
    return dockOpen && !coversCanvas(surface);
}

/** The phrases the lanes show, their held notes until `at`. */
function shownInk(at: number): Shown[] {
    const ink = useInk.getState();
    if (!lanesInSight() || !ink.phrases.length) return [];
    const { arrangement } = useArrangementStore.getState();
    const tb = timebase(arrangement ?? { tempoBpm: 120 });
    return [...new Set(ink.phrases.map((phrase) => phrase.on))].flatMap((instrument) => {
        const phrase = shownPhrase(ink, instrument);
        const on = phrase && !phrase.keeping && !phrase.looped ? laneOf(instrument) : undefined;
        const track = arrangement?.tracks.find((item) => (item.id ?? item.ref) === on);
        return phrase && on ? [{ phrase, on, lies: phraseLies(phrase, track, tb, at) }] : [];
    });
}

/** Put all that the lanes show into the song: notes at once, a sound in a moment. */
export async function keepShown(): Promise<void> {
    const opening = songOpening();
    if (opening && !await opening) return;
    const at = performance.now();
    await Promise.all(shownInk(at).map(({ phrase, on }) => keepPhrase(phrase, on, { at, choose: false })));
}

/** Whether the timeline shows something played that is not in the song yet. */
export const showsInk = (): boolean => shownInk(performance.now()).length > 0;

/** The notes it shows so, by the name of their lane. */
export const shownNotes = (): { name: string; notes: readonly InkNote[] }[] => shownInk(performance.now()).flatMap(({ phrase, on }) => {
    if (phrase.take) return [];
    const track = useArrangementStore.getState().arrangement?.tracks.find((item) => (item.id ?? item.ref) === on);
    return [{ name: (typeof on === 'object' ? on.name : track?.name) ?? '', notes: phrase.notes }];
});

export type Loop = Location & { endTick: number };

/** The loop the song is in at `tick`. */
export function loopAt(tick: number): Loop | undefined {
    const { arrangement, loopEnabled } = useArrangementStore.getState();
    const loop = loopEnabled ? arrangement?.locations?.find((location) => location.kind === 'loop') : undefined;
    return loop?.endTick !== undefined && tick < loop.endTick ? (loop as Loop) : undefined;
}

/** Whether the song, from `tick` on, comes to what lies there. */
function comesTo([from, to]: Shown['lies'], tick: number): boolean {
    const loop = loopAt(tick);
    return to > Math.min(tick, loop?.startTick ?? tick) && from < (loop?.endTick ?? Infinity);
}

/** The Play the engine has not answered yet: when it was asked for, and from where when that is not the playhead's place. */
const asked: { at: number; from?: number } = { at: Infinity };

/** The phrases of a microphone that are being compared with the song. */
const judged = new Set<number>();
/** Keep a phrase that no hand kept: what a microphone heard only where it is more than the song again, out of the loudspeakers. */
async function keepPlayed(phrase: Phrase, on: string | OpenLane | undefined, at: number): Promise<void> {
    if (phrase.take?.onlySong) {
        if (judged.has(phrase.id)) return;
        judged.add(phrase.id);
        const only = await phrase.take.onlySong().finally(() => judged.delete(phrase.id));
        const now = useInk.getState().phrases.find(({ id }) => id === phrase.id);
        if (only || !now || now.kept || now.wiped) return;
        phrase = now;
    }
    return keepPhrase(phrase, on, { at, choose: false });
}

/** The song has begun, and is at `tick`: what was struck since Play was asked for is where the song was then, or its first beat. */
function begun(tick: number, origin: number): void {
    const { phrases, begins } = useInk.getState();
    const start = asked.from ?? origin;
    for (const { id, along, take, startedAt, ticksPerMs } of phrases) {
        if (along && !take && startedAt >= asked.at) begins(id, start, performance.now() - (tick - start) / ticksPerMs);
    }
    Object.assign(asked, { at: Infinity, from: undefined });
}

/** Play from `tick`, or from where the playhead stands. What is struck until it is heard belongs to the beginning. */
export function playFrom(tick?: number, beat?: BeatGoingOn): void {
    asked.from = tick;
    useArrangementStore.getState().play(tick, beat);
}

/**
 * Play the song, with what its lanes show. It begins where the playhead
 * stands, or with what was played last where there was no room for it there;
 * Stop goes back to the playhead's place either way.
 */
export function playSong(): void {
    if (useArrangementStore.getState().isPlaying) return;
    hearTempo();
    beginSong();
    const at = performance.now();
    const { transportPending, playOriginTick, playheadTick } = useArrangementStore.getState();
    const placed = transportPending === 'seek' ? playOriginTick : playheadTick;
    const shown = shownInk(at);
    const last = useInk.getState().phrases.at(-1);
    const moved = shown.find(({ phrase, lies }) => phrase === last && !phrase.along && phrase.startTick === Math.round(placed) && lies[0] !== phrase.startTick);
    const from = moved?.lies[0];
    const begin = from ?? placed;
    const soon = shown.filter(({ lies }) => comesTo(lies, begin)).flatMap(({ phrase, on, lies }) => {
        const kept = keepPlayed(phrase, on, at);
        return phrase.take && lies[0] - begin < SOON_MS * phrase.ticksPerMs ? [kept] : [];
    });
    const songs = songsComing();
    if (songs) soon.push(songs);
    const play = () => { playFrom(from); };
    if (!soon.length) play();
    else void Promise.race([Promise.allSettled(soon), new Promise((resolve) => setTimeout(resolve, SOON_MS))]).then(play);
}

/** While the song plays, keep what was played along with it before it comes there again. Returns what ends it. */
export function followSong(): () => void {
    const keep = (tick: number, which: (phrase: Phrase) => boolean, end?: number) => {
        const now = performance.now();
        for (const { phrase, on, lies } of shownInk(now)) {
            if (!which(phrase) || !comesTo(lies, tick)) continue;
            // What is held so near to the loop's end is held to it.
            const at = end !== undefined && phrase.along ? phrase.startedAt + (end - phrase.startTick) / phrase.ticksPerMs : now;
            void keepPlayed(phrase, on, at);
        }
    };
    // What a microphone still hears is kept once it is over, which a loop's end makes it.
    const isOver = ({ take }: Phrase) => !take || take.over;
    /** The take a page records: since when, into which tracks, and between which ticks when it is punched in. */
    let recorded = { since: Infinity, into: [] as string[], from: 0, to: Infinity };
    /** What the ear has not ended yet as its take does: kept once it is over, a moment later. */
    const ringing = new Set<number>();
    const endTake = () => {
        for (const phrase of useInk.getState().phrases) {
            const on = laneOf(phrase.on);
            if (!phrase.take || !phrase.along || phrase.kept || phrase.startedAt < recorded.since || typeof on !== 'string' || !recorded.into.includes(on)) continue;
            if (phrase.startTick < recorded.from || phrase.startTick >= recorded.to) continue;
            if (phrase.take.over) void keepPhrase(phrase, on, { choose: false, over: true });
            else ringing.add(phrase.id);
        }
    };
    const offs = [
        useArrangementStore.subscribe((state, before) => {
            if (inWebCore() && state.isRecording !== before.isRecording) {
                const punch = state.punchEnabled ? state.arrangement?.locations?.find(({ kind }) => kind === 'punch') : undefined;
                if (state.isRecording) recorded = { since: performance.now(), into: state.armedTrackIds, from: punch?.startTick ?? 0, to: punch?.endTick ?? Infinity };
                else endTake();
            }
            if (state.transportPending !== before.transportPending && !state.isRecording) {
                if (state.transportPending === 'play') asked.at = performance.now();
                else if (before.transportPending === 'play' && state.isPlaying) begun(state.playheadTick, state.playOriginTick);
            }
            if (!state.isPlaying || state.transportMotion !== 1 || state.isRecording || !state.arrangement) return;
            if (state.transportPending === 'seek') {
                if (state.pendingSeekSample !== before.pendingSeekSample) keep(state.playOriginTick, isOver);
                return;
            }
            const tick = state.playheadTick;
            if (tick === before.playheadTick) return;
            const now = performance.now();
            const loop = loopAt(Math.min(tick, before.playheadTick));
            const ticksPerMs = ticksPerMsAt(state.arrangement, tick);
            const isEarly = ({ along, startTick, take }: Phrase) => !take && along && loop !== undefined && startTick < loop.endTick && startTick >= loop.endTick - EARLY_MS * ticksPerMs;
            if (tick < before.playheadTick) {
                if (loop) for (const { phrase } of shownInk(now)) if (isEarly(phrase)) useInk.getState().begins(phrase.id, loop.startTick, now - (tick - loop.startTick) / ticksPerMs);
                // What was struck since is of the round that has begun.
                const isNow = ({ along, startTick, startedAt }: Phrase) => along && Math.abs(startTick + (now - startedAt) * ticksPerMs - tick) < AHEAD_MS * ticksPerMs;
                keep(tick, (phrase) => isOver(phrase) && !isNow(phrase));
            } else if (loop && loop.endTick - tick < AHEAD_MS * ticksPerMs) {
                keep(loop.startTick, (phrase) => isOver(phrase) && !isEarly(phrase), loop.endTick);
            }
        }),
        useInk.subscribe(({ phrases }, before) => {
            const { isPlaying, isRecording, transportMotion, currentTick } = useArrangementStore.getState();
            if (ringing.size && phrases !== before.phrases) for (const phrase of phrases) if (phrase.take?.over && ringing.delete(phrase.id)) void keepPhrase(phrase, laneOf(phrase.on), { choose: false, over: true });
            if (phrases === before.phrases || !isPlaying || isRecording || transportMotion !== 1) return;
            // Told that it is over, and not that keeping it failed, which would be tried for ever.
            const ended = phrases.filter((phrase) => phrase.take?.over && !phrase.kept && !phrase.keeping && before.phrases.some((was) => was !== phrase && was.id === phrase.id && !was.keeping));
            if (ended.length) keep(currentTick(), (phrase) => ended.includes(phrase));
        }),
    ];
    return () => { for (const off of offs) off(); };
}
