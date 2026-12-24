/**
 * A loop played like a show. While it goes round, each round is remembered as
 * it is heard: what the song held, which tracks were silent and when, and
 * where hands had its levels and dials. Nobody presses Record, and nothing of
 * it is in the song until someone pulls it out of the loop (`unroll.ts`).
 *
 * - **A show is what was done.** Playing a loop to listen to it adds nothing,
 *   and takes nothing away of the show before.
 * - **It is of one loop.** Another stretch is another show.
 * - It is not saved. What it became, once pulled out, is.
 */

import { create } from 'zustand';
import { useArrangementStore } from '../store/arrangementStore';
import { useHistoryStore } from '../store/historyStore';
import { outputStageRefs } from './automation';
import { ticksPerMsAt } from './tempoMap';
import { DEFAULT_PPQ } from './time';
import { onTurn } from './turns';
import type { Arrangement, AutomationPoint, Location } from './types';
import { silentIn, unrolled, type HeardRound } from './unroll';
import type { Verb } from './verbs';

/** A hand this near to a beat, in milliseconds, meant the beat. */
const NEAR_MS = 120;
/** What was sung in a round is kept this long after it, at most. */
const LATE_MS = 1000;
/** So many rounds with nothing done stay at the end: after the last change the loop is heard for a while. */
const MOST_ALIKE = 4;
/** As many as are remembered. */
const MOST_ROUNDS = 256;

type Loop = Location & { endTick: number };

interface Round extends HeardRound {
    silent: Array<{ at: number; who: ReadonlySet<string> }>;
    dials: Map<string, { before: number; points: AutomationPoint[] }>;
    /** Something was done in it. */
    done: boolean;
    /** How far it was heard, in ticks. */
    heard: number;
}

interface Show {
    startTick: number;
    endTick: number;
    /** The last of them is the one it is in, or was stopped in. */
    rounds: Round[];
}

/** The show that can be pulled out, by the loop it is of. */
export const useShow = create<{ show: { startTick: number; endTick: number; rounds: number } | null }>(() => ({ show: null }));

let show: Show | null = null;

const loopOf = (arrangement: Arrangement | null): Loop | undefined => arrangement?.locations?.find((location): location is Loop => location.kind === 'loop' && location.endTick !== undefined);
const isOf = (one: Pick<Loop, 'startTick' | 'endTick'> | null | undefined, { startTick, endTick }: Loop) => one?.startTick === startTick && one.endTick === endTick;
/** A round counts once something was done in it, or most of it was heard. */
const counts = ({ done, heard }: Round, { startTick, endTick }: Show) => done || heard >= (endTick - startTick) / 2;

/** What a press pulls out: all but a long tail in which nothing happened. A hand that pulls holds on to them, for the loop goes round meanwhile. */
export function rounds(): readonly HeardRound[] {
    if (!show) return [];
    const all = show.rounds.filter((round) => counts(round, show!));
    const last = all.reduce((at, round, i) => (round.done ? i : at), -1);
    return last < 0 ? [] : all.slice(0, last + 1 + MOST_ALIKE);
}

function say(): void {
    const count = rounds().length;
    const next = show && count > 1 ? { startTick: show.startTick, endTick: show.endTick, rounds: count } : null;
    const now = useShow.getState().show;
    if (now?.startTick !== next?.startTick || now?.endTick !== next?.endTick || now?.rounds !== next?.rounds) useShow.setState({ show: next });
}

/** Remember what loops are played like, from now on. Returns what ends it. */
export function followShow(): () => void {
    /** The loop that goes round, the round it is in and the one before. */
    let of: Loop | undefined;
    let round: Round | null = null;
    let before: Round | null = null;
    /** A round began by the clock: the engine has not told of it yet. */
    let early = false;
    /** Something was done since Play: from then on every round is of the show. */
    let isShow = false;
    let seen = useArrangementStore.getState().arrangement;
    /** The song without what a hand that is still down does to it. */
    let settled = seen;
    let { cursor, entries } = useHistoryStore.getState();

    const ticks = (ms: number, song: Arrangement) => ms * ticksPerMsAt(song, useArrangementStore.getState().currentTick());
    /** Where the song is in the loop. */
    const here = () => Math.max(0, Math.min(of!.endTick - of!.startTick - 1, Math.round(useArrangementStore.getState().currentTick() - of!.startTick)));

    const begin = () => {
        if (!settled) return;
        early = false;
        round = { song: settled, silent: [{ at: 0, who: silentIn(settled) }], dials: new Map(), done: false, heard: 0 };
        if (isShow) show!.rounds.push(round);
        if (show && show.rounds.length > MOST_ROUNDS) show.rounds.shift();
    };
    const end = () => {
        if (!round) return;
        round.heard = of!.endTick - of!.startTick;
        [before, round] = [round, null];
    };
    /** What is done right where the loop comes round is of the round that is heard, though no frame has told of it. */
    const catchUp = () => {
        if (!round || round.heard - here() <= (of!.endTick - of!.startTick) / 2) return;
        end();
        begin();
        early = true;
    };
    const stop = () => {
        // One that had only begun was no round.
        if (isShow && show && round && !counts(round, show)) show.rounds.pop();
        [before, round, isShow] = [null, null, false];
        say();
    };
    const did = () => {
        if (!round) return;
        round.done = true;
        if (!isShow) {
            if (!isOf(show, of!)) show = { startTick: of!.startTick, endTick: of!.endTick, rounds: [] };
            // A new one begins with the loop as it was before anything was done.
            show!.rounds.push(...(before && (before.done || !show!.rounds.length) ? [before] : []), round);
            isShow = true;
        }
        say();
    };
    const turn = (ref: string, value: number, was: number) => {
        catchUp();
        if (!round) return;
        const dial = round.dials.get(ref) ?? { before: was, points: [] };
        round.dials.set(ref, dial);
        const tick = here();
        const last = dial.points.at(-1);
        if (last && last.tick >= tick) last.value = value;
        else dial.points.push({ tick, value });
        did();
    };

    /** The song is another one now. */
    const changed = (arrangement: Arrangement | null, held: boolean) => {
        catchUp();
        const was = seen;
        seen = arrangement;
        if (!arrangement) return void (settled = null);
        // A level is heard as it moves, everything else once the hand lets go.
        if (round && was && arrangement.tracks !== was.tracks) {
            const tracks = new Map(was.tracks.map((track) => [track.id, track]));
            for (const track of arrangement.tracks) {
                const old = tracks.get(track.id);
                if (!old || old === track) continue;
                const { gain, pan } = outputStageRefs(track);
                if ((old.gainDb ?? 0) !== (track.gainDb ?? 0)) turn(gain, track.gainDb ?? 0, old.gainDb ?? 0);
                if ((old.pan ?? 0) !== (track.pan ?? 0)) turn(pan, track.pan ?? 0, old.pan ?? 0);
            }
        }
        if (held) return;
        const sounds = (song: Arrangement | null) => song?.tracks.reduce((sum, { clips }) => sum + clips.filter(({ sourceId }) => song.sources?.[sourceId]?.kind === 'audio').length, 0) ?? 0;
        // What was sung in the round before takes a moment to be kept.
        if (round && before && round.heard < ticks(LATE_MS, arrangement) && sounds(arrangement) > sounds(settled)) Object.assign(before, { song: arrangement, done: true });
        settled = arrangement;
        if (!round) return;
        round.song = arrangement;
        const who = silentIn(arrangement);
        const last = round.silent.at(-1)!;
        if (who.size === last.who.size && [...who].every((id) => last.who.has(id))) return;
        const ppq = arrangement.ppq ?? DEFAULT_PPQ;
        const at = here();
        const beat = Math.round(at / ppq) * ppq;
        const from = Math.abs(beat - at) < ticks(NEAR_MS, arrangement) ? beat : at;
        if (from <= last.at) last.who = who;
        else round.silent.push({ at: from, who });
        did();
    };

    const offs = [
        useArrangementStore.subscribe((state, { playheadTick }) => {
            // Another listener may have edited the song since this was said.
            const { arrangement, isGestureOpen } = useArrangementStore.getState();
            const held = isGestureOpen();
            if (arrangement !== seen) {
                // What makes another loop of it, as pulling it out does, was not done in this one.
                const next = loopOf(arrangement);
                if (!held && of && !(next && isOf(of, next))) stop();
                changed(arrangement, held);
            }
            const loop = state.loopOn ? loopOf(settled) : undefined;
            const rolls = loop && state.isPlaying && !state.isRecording && state.transportMotion === 1 && state.transportPending === null;
            if (!rolls || (of && !isOf(of, loop))) stop();
            of = rolls ? loop : undefined;
            const { playheadTick: tick } = state;
            if (!of || !settled || tick === playheadTick || tick < of.startTick || tick >= of.endTick) return;
            const at = tick - of.startTick;
            // A frame of the engine may say a place a hair before the one drawn last: that is no round.
            const half = (of.endTick - of.startTick) / 2;
            if (early && at > half) return;
            early = false;
            const isRound = round !== null && round.heard - at > half;
            if (isRound) end();
            // One that is heard from its middle is none: the next one is.
            if (isRound || (!round && at < ticks(LATE_MS, settled) / 2)) begin();
            if (round) round.heard = Math.max(round.heard, at);
            say();
        }),
        onTurn((turns) => { for (const { ref, value, before: was } of turns) turn(ref, value, typeof was === 'number' ? was : value); }),
        useHistoryStore.subscribe((state) => {
            if (state.entries === entries && state.cursor === cursor) return;
            const entry = state.entries[Math.max(0, Math.min(cursor, state.cursor - 1))];
            ({ cursor, entries } = state);
            if (entry?.verbs.some(({ domain }) => domain === 'arrangement')) did();
        }),
    ];
    return () => {
        for (const off of offs) off();
        show = null;
        useShow.setState({ show: null });
    };
}

type Stretch = Pick<Loop, 'startTick' | 'endTick'>;

/** The loops that were pulled out here and what they became, as an undo and a redo find them again. */
const pulledOut = new Set<string>();
const asPulled = (short: Stretch, long: Stretch) => `${short.startTick} ${short.endTick} ${long.endTick}`;

/**
 * Where what plays goes on when an edit made the loop `was` the loop `is`:
 * so many ticks further on when a show was pulled out of it, into the loop
 * again when that was taken back, and `null` when it was something else.
 */
export function goesAlong(was: Stretch | undefined, is: Stretch | undefined): { by: number } | { into: Stretch } | null {
    if (!was || !is || was.startTick !== is.startTick) return null;
    if (pulledOut.has(asPulled(was, is))) return { by: is.endTick - was.endTick };
    return pulledOut.has(asPulled(is, was)) ? { into: is } : null;
}

/** The edit that pulls the show out of its loop: its last `count` rounds, or as many as a press does. */
export function pullOut(arrangement: Arrangement, count?: number, all = rounds()): Verb[] {
    const loop = loopOf(arrangement);
    if (!loop || !isOf(show, loop)) return [];
    const pulled = count === undefined ? all : all.slice(-Math.max(1, count));
    if (pulled.length > 1) pulledOut.add(asPulled(loop, { ...loop, endTick: loop.startTick + pulled.length * (loop.endTick - loop.startTick) }));
    // The last is the loop as it is now, with all that was done to it since.
    return unrolled(arrangement, loop, pulled.map((round, i) => (i === pulled.length - 1 ? { ...round, song: arrangement } : round)), useArrangementStore.getState().mintId);
}
