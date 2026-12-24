/**
 * A song that a Player played while somebody played to it goes into the
 * timeline with them: once what the hands played is kept there, the song lies
 * under it, as a clip of its own file on a track of its own, from the beat and
 * the place in the song where it came in. So Play has both from then on, and
 * the export too. A song that was stopped ends there, and one that only stopped
 * with the transport lies there to its end: the set goes on. It is a step of
 * undo of its own.
 *
 * Only what ran on the beat at the song's own tempo: a clip plays its file as
 * it is. What is heard through a Decks is a mix, and stays there. While its
 * Player still plays a song is not put there, or it would be heard twice.
 */

import { soundTracks } from '../song/beginSong';
import { useInk } from '../song/ink';
import { DEFAULT_PPQ } from '../song/time';
import type { Arrangement, ArrangementTrack } from '../song/types';
import { bringSound, dropSounds, useArrangementStore } from '../store/arrangementStore';
import { parseBlobRef } from './coreLive';
import type { CoreSession } from './CoreSession';
import { findSong } from './coreSongs';
import { useCoreTransport } from './coreTransport';
import type { CoreValueHub } from './coreValues';
import { rowOf } from './decks';
import { PLAYER } from './playsAtOnce';
import { beatAt, songName, timeOf, type Grid } from './songGrid';

/** A part of a song as it was heard with the transport: from beat to beat of that, and from which second of the song on. */
export interface Stretch {
    from: number;
    to: number;
    at: number;
    /** Only the transport stopped it. */
    goesOn: boolean;
}

/** A word of the engine is late: a song that is this far from where it was, in beats, has moved. */
const MOVED = 0.4;
/** So many words in a row say that it has: one alone may be from before. */
const SURE = 3;
/** From one part of a song to the next is no longer than this, in beats, when it goes on without a rest. */
const SEAM = 1;
/** Shorter than this, in beats, it was no song. */
const LEAST = 1;
/** As near as this two tempos are one: a millisecond in five minutes. */
const SAME = 0.002;
/** How long a song may take to be read, in milliseconds. */
const READS = 120_000;
/** The stretches that wait for something to be kept beside them. */
const MOST = 50;

/** Where a song lies on the beats of the transport, told from both places as they come. A Player that follows keeps beat on beat. */
export class Following {
    private readonly grid: Grid;
    private readonly tell: (stretch: Stretch) => void;
    /** By how many beats the transport is ahead of the song, from which beat of the song on, and the last beat that was heard so. */
    private run: { ahead: number; from: number; last: number } | null = null;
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
        this.run = { ahead, from, last: beat };
    }

    /** It ends here; `goesOn` when only the transport stopped. */
    end(goesOn = false): void {
        const { run } = this;
        this.run = null;
        this.strays = 0;
        if (!run) return;
        const from = run.from + run.ahead;
        const early = Math.max(0, -from);
        if (run.last - from - early >= LEAST) this.tell({ from: from + early, to: run.last, at: Math.max(0, timeOf(this.grid, run.from + early)), goesOn });
    }
}

/** A stretch of a song that was played along, ready to be put into the timeline. */
interface Played extends Stretch {
    node: string;
    blob: string;
    gain: number;
}

const overlap = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from < b.to && b.from < a.to;

/** Of what each Player played, the last at each place: a loop of the timeline is one place, heard again and again. */
export function lastHeard<One extends Stretch & { node: string }>(all: readonly One[]): One[] {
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

export function attachSongsAlong(session: CoreSession, hub: CoreValueHub): () => void {
    let alive = true;
    /** For each Player that plays: what ends it. */
    const playing = new Map<string, () => void>();
    const watched = new Map<string, () => void>();
    let played: Played[] = [];
    const read = new Set<string>();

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
        if (!sets || !blob || !ref || playing.has(node) || rowOf(session.patch, node)) return;
        let over = false;
        playing.set(node, () => { over = true; });
        const grid = await gridOf(sets, ref.hash);
        if (over || !alive) return;
        if (!grid) return void playing.delete(node);
        const following = new Following(grid, (stretch) => {
            played = [...played, { ...stretch, node, blob, gain: Number(sets.get('level') ?? 1) }].slice(-MOST);
        });
        const hear = (seconds: string | undefined) => {
            const { arrangement, isPlaying, transportPending, transportMotion, currentTick } = useArrangementStore.getState();
            const { status } = useCoreTransport.getState();
            const rolls = arrangement && isPlaying && transportPending === null && transportMotion === 1;
            if (!isPlaying) {
                following.end(true);
                return settle();
            }
            const follows = Number(session.patch.nodes.get(node)?.sets.get('follow') ?? 1) >= 0.5;
            if (!rolls || !follows || !status || status.map || Math.abs(status.bpm - grid.bpm) > SAME || seconds === undefined) return following.end();
            following.hear(currentTick() / (arrangement.ppq ?? DEFAULT_PPQ), Number(seconds));
            // Somebody plays to it: the song is read now, so that it is there when they keep what they played.
            if (!read.has(blob) && useInk.getState().phrases.some((phrase) => phrase.along && !phrase.kept && !phrase.wiped)) {
                read.add(blob);
                void bringSound({ blob });
            }
        };
        const off = hub.subscribe(`${node}.position`, hear);
        playing.set(node, () => { off(); following.end(!useArrangementStore.getState().isPlaying); });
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
        const beside = (one: Played) => useInk.getState().phrases.some(({ kept, along, lies }) => kept && along && lies && overlap(one, { from: lies[0] / ppq, to: lies[1] / ppq }));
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
    const putIn = async ({ blob, from, to, at, goesOn, gain }: Played, ppq: number) => {
        const { arrangement, mintId } = useArrangementStore.getState();
        const ref = parseBlobRef(blob);
        if (!arrangement || !ref) return;
        const [start, end] = [from * ppq, to * ppq];
        const track = trackOf(arrangement, ref.hash);
        if (track?.clips.some((clip) => clip.startTick < end && start < clip.startTick + clip.lengthTick)) return;
        const next = Math.min(...track?.clips.map((clip) => clip.startTick).filter((tick) => tick >= end) ?? []);
        const name = songName(ref.name);
        const { problems } = await dropSounds(track ? track.id ?? track.ref : (names) => soundTracks(names, mintId), start, [{ blob, name, from: at, ticks: (goesOn ? next : end) - start, gain }]);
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
        session.on('loaded', () => { played = []; look(); }),
        session.on('op', ({ op }) => { if (op === 'node' || op === 'del' || op === 'kind') look(); }),
        useInk.subscribe(({ phrases }, before) => { if (phrases !== before.phrases && phrases.some(({ kept }) => kept)) settle(); }),
    ];
    look();
    return () => {
        alive = false;
        for (const off of [...offs, ...watched.values()]) off();
        for (const node of [...playing.keys()]) ends(node);
    };
}
