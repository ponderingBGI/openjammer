/**
 * A song that a Player played while somebody played to it goes into the
 * timeline with them: once what the hands played is kept there, the song lies
 * under it, as a clip of its own file on a track of its own, from the beat and
 * the place in the song where it came in. So Play has both from then on, and
 * the export too. A song that was stopped ends there, and one that only stopped
 * with the transport lies there to its end: the set goes on. It is a step of
 * undo of its own.
 *
 * The clip follows the tempo from the song's own, as the Player did. Through a
 * Decks a song is there while its row is heard, and fades where the row came
 * and went; that the lows change hands half way stays with the Decks. A loop
 * is one clip that goes round. While its Player still plays a song is not put
 * there, or it would be heard twice.
 */

import { newTracks } from '../song/beginSong';
import { phraseEnd, useInk } from '../song/ink';
import { DEFAULT_PPQ } from '../song/time';
import type { Arrangement, ArrangementTrack } from '../song/types';
import { bringSound, dropSounds, useArrangementStore } from '../store/arrangementStore';
import { parseBlobRef } from './coreLive';
import type { CoreSession } from './CoreSession';
import { findSong } from './coreSongs';
import { useCoreTransport } from './coreTransport';
import type { CoreValueHub } from './coreValues';
import { rowOf, tempoFor } from './decks';
import { PLAYER } from './playsAtOnce';
import { beatAt, songName, timeOf, type Grid } from './songGrid';

/** A part of a song as it was heard with the transport: from beat to beat of that, and from which second of the song on. */
export interface Stretch {
    from: number;
    to: number;
    at: number;
    /** Only the transport stopped it. */
    goesOn: boolean;
    /** When it was heard, on the clock of the page in milliseconds. */
    since: number;
    until: number;
}

/** A word of the engine is late: a song that is this far from where it was, in beats, has moved. */
const MOVED = 0.4;
/** So many words in a row say that it has: one alone may be from before. */
const SURE = 3;
/** From one part of a song to the next is no longer than this, in beats, when it goes on without a rest. */
const SEAM = 1;
/** Shorter than this, in beats, it was no song. */
const LEAST = 1;
/** Further than this from the tempo it follows, in octaves, a song is taken at half or double: as `double` in `core/oj-player/src/deck.rs`. */
const OCTAVE = 0.6;
/** Closer than this, in beats, two places are one. */
const ONE = 0.02;
/** A song that is heard on the same beats again after no more than this, in beats, was there all along: a page that is busy hears its words late. */
const LAPSE = 4;
/** The same on the clock, in milliseconds: the next round of the timeline comes by the same beats too. */
const LAPSED = 4000;
/** How long a song may take to be read, in milliseconds. */
const READS = 120_000;
/** The stretches that wait for something to be kept beside them. */
const MOST = 50;
/** What was played further than this from a song, in milliseconds, was not played to it: the words of both are late by less. */
const LATE = 1000;

/** Where a song lies on the beats of the transport, told from both places as they come. A Player that follows keeps beat on beat. */
export class Following {
    private readonly grid: Grid;
    private readonly tell: (stretch: Stretch) => void;
    /** By how many beats the transport is ahead of the song, from which beat of the song on, and the last beat that was heard so. */
    private run: { ahead: number; from: number; last: number; since: number } | null = null;
    private strays = 0;

    constructor(grid: Grid, tell: (stretch: Stretch) => void) {
        this.grid = grid;
        this.tell = tell;
    }

    /** The transport is at `beat` and the song at `seconds`. */
    hear(beat: number, seconds: number): void {
        const { run } = this;
        const song = beatAt(this.grid, seconds);
        if (run && Math.abs(beat - song - run.ahead) < MOVED) {
            this.strays = 0;
            run.last = Math.max(run.last, beat);
            return;
        }
        if (run && ++this.strays < SURE) return;
        // It came in on the beat before the first word of it, or with its file.
        const from = Math.max(Math.floor(song + 0.1), beatAt(this.grid, 0));
        const ahead = Math.round(beat - song);
        // It went round, or somewhere else: what was before ends right there, whatever a late word said.
        if (run && Math.abs(from + ahead - run.last) < SEAM) run.last = from + ahead;
        this.end();
        this.run = { ahead, from, last: beat, since: performance.now() };
    }

    /** It ends here; `goesOn` when only the transport stopped. */
    end(goesOn = false): void {
        const { run } = this;
        this.run = null;
        this.strays = 0;
        if (!run) return;
        const from = run.from + run.ahead;
        const early = Math.max(0, -from);
        if (run.last - from - early >= LEAST) this.tell({ from: from + early, to: run.last, at: Math.max(0, timeOf(this.grid, run.from + early)), goesOn, since: run.since, until: performance.now() });
    }
}

/** A stretch of a song that was played along, ready to be put into the timeline. */
interface Played extends Stretch {
    node: string;
    blob: string;
    gain: number;
    /** The beats a minute it was counted in. */
    bpm: number;
    /** The beat a Decks had brought it in by, and the one it began to leave on. */
    came: number;
    leaves: number | null;
    /** Which time it was heard without a break: a cut on a Decks, or a stop, begins another. */
    heard: number;
    /** A loop: so many beats from `at` again and again, the first time from so many on. */
    round?: number;
    into?: number;
}

/** `next` as the next round of `one`, where the song went back in it without a rest; null where it is something else. */
export function goneRound<One extends Pick<Played, 'from' | 'to' | 'at' | 'goesOn' | 'bpm' | 'leaves' | 'round' | 'into'>>(one: One, next: One): One | null {
    const near = (a: number, b: number) => Math.abs(a - b) < ONE;
    if (one.bpm !== next.bpm || !near(one.to, next.from)) return null;
    const back = ((one.at - next.at) * one.bpm) / 60;
    const { round = one.to - one.from + back, into = back } = one;
    const whole = (one.to - one.from + into) / round;
    if (back < -ONE || (one.round && !near(back, 0)) || !near(whole, Math.round(whole)) || next.to - next.from > round + ONE) return null;
    return { ...one, at: next.at, to: next.to, goesOn: next.goesOn, leaves: next.leaves, round, into };
}

/**
 * `one` up to the end of `next`, where the song only went on in it, beat on
 * beat, and its words were late; null where it is something else: it was not
 * heard for a while, it is another part, or the timeline went round.
 */
export function goneOn<One extends Pick<Played, 'from' | 'to' | 'at' | 'since' | 'until' | 'bpm' | 'came' | 'leaves' | 'round' | 'heard'>>(one: One, next: One): One | null {
    if (one.heard !== next.heard || one.bpm !== next.bpm || one.round || (one.leaves !== null && one.leaves !== next.leaves)) return null;
    const rest = next.from - one.to;
    const moved = ((next.at - one.at) * one.bpm) / 60 - (next.from - one.from);
    if (rest < -SEAM || rest > LAPSE || next.since - one.until > LAPSED || Math.abs(moved) > ONE) return null;
    return { ...next, from: one.from, at: one.at, since: one.since, came: Math.max(one.came, next.came) };
}

const overlap = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from < b.to && b.from < a.to;

/** Whether what was played from `began` to `ended` was played to this stretch, and not to another song that was at the same bars before or after. */
export const playedTo = ({ since, until }: Pick<Stretch, 'since' | 'until'>, began: number, ended: number): boolean => began < until + LATE && since < ended + LATE;

/** Of what each Player played, the last at each place: a loop of the timeline is one place, heard again and again. */
export function lastHeard<One extends Pick<Stretch, 'from' | 'to'> & { node: string }>(all: readonly One[]): One[] {
    return [...all].reverse().reduce<One[]>((kept, one) => (kept.some((later) => later.node === one.node && overlap(later, one)) ? kept : [...kept, one]), []);
}

/** The track that holds this song and nothing else. */
function trackOf({ tracks, sources = {} }: Arrangement, hash: string): ArrangementTrack | undefined {
    return tracks.find(({ clips }) => clips.length && clips.every(({ sourceId }) => { const source = sources[sourceId]; return source?.kind === 'audio' && source.assetId === hash; }));
}

/** What is on its way into the timeline. */
let coming: Promise<void> | null = null;
/** Resolves once the songs that go into the timeline now are there; null while there are none. */
export const songsComing = (): Promise<void> | null => coming;

let goesAlong: (node: string, hash: string) => boolean = () => false;
/** Whether a song has a place in the timeline, or is to have one as soon as what was played to it is kept: Play has it there. */
export const isSongAlong = (node: string, hash: string): boolean => goesAlong(node, hash);

export function attachSongsAlong(session: CoreSession, hub: CoreValueHub): () => void {
    let alive = true;
    /** For each Player that plays: what ends it. */
    const playing = new Map<string, () => void>();
    const watched = new Map<string, () => void>();
    let played: Played[] = [];
    let times = 0;
    const read = new Set<string>();
    /** The row of a Decks each Player is on, until the patch changes. */
    let rows = new Map<string, ReturnType<typeof rowOf>>();
    const rowNow = (node: string) => {
        if (!rows.has(node)) rows.set(node, rowOf(session.patch, node));
        return rows.get(node)!;
    };
    /** Whether a Player is heard, and whether its row is on its way in or out. */
    const placeOf = (node: string) => {
        const place = rowNow(node);
        const [front, coming] = ['front', 'coming'].map((port) => Number((place && session.values.get(`${place.decks}.${port}`)) ?? NaN));
        // A Decks that was just made has not said a word: what played plays on.
        if (!place || Number.isNaN(front) || Number.isNaN(coming)) return { heard: true, comes: false, leaves: false };
        const comes = coming === place.row;
        return { heard: comes || front === place.row, comes, leaves: !comes && coming! > 0 };
    };

    /** The song's own tempo and first downbeat: set by hand, or found. */
    const gridOf = async (sets: ReadonlyMap<string, string>, hash: string): Promise<Grid | null> => {
        const found = await findSong(session, hash, READS);
        const bpm = Number(sets.get('bpm') ?? 0) || found?.bpm || 0;
        const first = Number(sets.get('first') ?? -1);
        return bpm > 0 ? { bpm, first: first >= 0 ? first : found?.first ?? 0 } : null;
    };

    const follow = async (node: string) => {
        const sets = session.patch.nodes.get(node)?.sets;
        const blob = sets?.get('song');
        const ref = parseBlobRef(blob ?? '');
        if (!sets || !blob || !ref || playing.has(node)) return;
        let over = false;
        playing.set(node, () => { over = true; });
        const own = await gridOf(sets, ref.hash);
        if (over || !alive) return;
        if (!own) return void playing.delete(node);
        let came = 0;
        let leaves: number | null = null;
        let heard = ++times;
        const followed = (bpm: number) => new Following({ ...own, bpm }, (stretch) => {
            const one: Played = { ...stretch, ...(leaves === null ? {} : { to: Math.max(leaves, Math.round(stretch.to)), goesOn: false }), node, blob, gain: Number(sets.get('level') ?? 1), bpm, came: Math.round(came), leaves, heard };
            const before = played.filter((other) => other.node === node && other.blob === blob);
            const last = before.at(-1);
            const round = last && goneRound(last, one);
            // What was heard in between is late words, no other part of the song.
            const since = round ? before.length - 1 : before.map((other) => goneOn(other, one) !== null).lastIndexOf(true);
            const whole = round ? { ...round, until: one.until } : (since >= 0 && goneOn(before[since]!, one)) || one;
            const gone = new Set(since < 0 ? [] : before.slice(since));
            played = [...played.filter((other) => !gone.has(other)), whole].slice(-MOST);
        });
        let bpm = own.bpm;
        let following = followed(bpm);
        const stops = (goesOn = false) => {
            following.end(goesOn);
            [came, leaves, heard] = [0, null, ++times];
        };
        const hear = (seconds: string | undefined) => {
            const { arrangement, isPlaying, transportPending, transportMotion, playheadTick } = useArrangementStore.getState();
            const { status } = useCoreTransport.getState();
            const rolls = arrangement && isPlaying && transportPending === null && transportMotion === 1;
            if (!isPlaying) {
                stops(true);
                return settle();
            }
            const follows = Number(session.patch.nodes.get(node)?.sets.get('follow') ?? 1) >= 0.5;
            const place = placeOf(node);
            if (!rolls || !follows || !status || !place.heard || seconds === undefined) return stops();
            if (Math.abs(Math.log2(status.bpm / bpm)) >= OCTAVE) {
                following.end();
                bpm = tempoFor(own.bpm, status.bpm);
                following = followed(bpm);
            }
            // As the engine said it: where the tempo glides, what is worked out from there on is off.
            const beat = playheadTick / (arrangement.ppq ?? DEFAULT_PPQ);
            if (place.comes) came = beat;
            leaves = place.leaves ? leaves ?? Math.round(beat) : null;
            following.hear(beat, Number(seconds));
            // Somebody plays to it: the song is read now, so that it is there when they keep what they played.
            if (!read.has(blob) && useInk.getState().phrases.some((phrase) => phrase.along && !phrase.kept && !phrase.wiped)) {
                read.add(blob);
                void bringSound({ blob });
            }
        };
        const off = hub.subscribe(`${node}.position`, hear);
        playing.set(node, () => { off(); stops(!useArrangementStore.getState().isPlaying); });
    };
    const ends = (node: string) => {
        playing.get(node)?.();
        playing.delete(node);
    };

    /** Put the songs that were heard with something the timeline has now beside it. */
    const settle = () => {
        const { arrangement, isPlaying } = useArrangementStore.getState();
        if (!arrangement || !played.length) return;
        const ppq = arrangement.ppq ?? DEFAULT_PPQ;
        const beside = (one: Played) => useInk.getState().phrases.some((phrase) => {
            const { kept, along, lies, startedAt } = phrase;
            return kept && along && lies && overlap(one, { from: lies[0] / ppq, to: lies[1] / ppq }) && playedTo(one, startedAt, phraseEnd(phrase, performance.now()));
        });
        const ready = played.filter((one) => !(isPlaying && playing.has(one.node)) && beside(one));
        if (!ready.length) return;
        // The later first: each lies there up to the next.
        const now = lastHeard(ready).sort((a, b) => b.from - a.from);
        played = played.filter((one) => !ready.includes(one));
        const before = coming;
        const put = (async () => {
            await before;
            for (const one of now) {
                // It may take a moment to be read. Notes that an undo took back meanwhile take their song with them.
                await bringSound({ blob: one.blob });
                if (alive && beside(one)) await putIn(one, ppq);
            }
        })();
        coming = put;
        void put.finally(() => { if (coming === put) coming = null; });
    };
    const putIn = async ({ blob, from, to, at, goesOn, gain, bpm, came, leaves, round, into }: Played, ppq: number) => {
        const { arrangement, mintId } = useArrangementStore.getState();
        const ref = parseBlobRef(blob);
        if (!arrangement || !ref) return;
        const [start, end] = [from * ppq, to * ppq];
        const track = trackOf(arrangement, ref.hash);
        if (track?.clips.some((clip) => clip.startTick < end && start < clip.startTick + clip.lengthTick)) return;
        const next = Math.min(...track?.clips.map((clip) => clip.startTick).filter((tick) => tick >= end) ?? []);
        const name = songName(ref.name);
        const sound = {
            blob, name, from: at, ticks: (goesOn && !round ? next : end) - start, gain, bpm,
            ...(round ? { round: round * ppq, into: (into ?? 0) * ppq } : {}),
            fades: [(came - from) * ppq, leaves === null ? 0 : (to - leaves) * ppq] as const,
        };
        const { problems } = await dropSounds(track ? track.id ?? track.ref : (names) => newTracks(names, mintId), start, [sound]);
        if (problems.length) useArrangementStore.setState({ transportError: problems.join('; ') });
    };

    const look = () => {
        for (const [node, { kind }] of session.patch.nodes) {
            if (kind !== PLAYER || watched.has(node)) continue;
            watched.set(node, hub.subscribe(`${node}.playing`, (value) => {
                if (value === '1') return void follow(node);
                ends(node);
                settle();
            }));
        }
        for (const [node, off] of watched) {
            if (session.patch.nodes.get(node)?.kind === PLAYER) continue;
            off();
            ends(node);
            watched.delete(node);
        }
    };
    const offs = [
        session.on('loaded', () => { played = []; rows = new Map(); look(); }),
        session.on('op', ({ op }) => { rows = new Map(); if (op === 'node' || op === 'del' || op === 'kind') look(); }),
        useInk.subscribe(({ phrases }, before) => { if (phrases !== before.phrases && phrases.some(({ kept }) => kept)) settle(); }),
    ];
    look();
    goesAlong = (node, hash) => {
        const { tracks = [], sources = {} } = useArrangementStore.getState().arrangement ?? {};
        const lies = tracks.some(({ clips }) => clips.some(({ sourceId }) => { const source = sources[sourceId]; return source?.kind === 'audio' && source.assetId === hash; }));
        return lies || played.some((one) => one.node === node && useInk.getState().phrases.some((phrase) => phrase.along && !phrase.wiped && playedTo(one, phrase.startedAt, phraseEnd(phrase, performance.now()))));
    };
    return () => {
        alive = false;
        goesAlong = () => false;
        for (const off of [...offs, ...watched.values()]) off();
        for (const node of [...playing.keys()]) ends(node);
    };
}
