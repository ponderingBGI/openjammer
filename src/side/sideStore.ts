/**
 * The side of a record that is being made into songs (`SideSplit.tsx`): its
 * sound, where its songs begin, and what they are called. Nothing of it is
 * written before `keepSide`, and the takes stay as they are. What was done to
 * a side by hand is there again when it is opened again, and Ctrl+Z goes back.
 */

import { create } from 'zustand';
import { keptBytes } from '../core/audition';
import type { CoreSession } from '../core/CoreSession';
import { BLOB_MAX, parseBlobRef } from '../core/coreLive';
import { cutByPauses, cutBySleeve, pausesOf, songsOf, type Cuts, type Pause } from './pauses';
import type { SleeveSide } from './sleeves';
import { SideSound, type Levels } from './sound';

export interface SideSong {
    /** Where it begins, in seconds. */
    from: number;
    title: string;
    artist: string;
}
interface Listened {
    sound: SideSound;
    levels: Levels;
    found: { pauses: Pause[]; from: number; to: number };
}
interface SideState {
    open: boolean;
    /** Why there is nothing to see. */
    why: string | null;
    side: Listened | null;
    songs: readonly SideSong[];
    /** Where the last one ends. */
    to: number;
    album: string;
    sides: readonly SleeveSide[];
    /** Which of them this is. */
    is: number;
    close: () => void;
}

const NOTHING = { why: null, side: null, songs: [], to: 0, album: '', sides: [], is: 0 } as const;
export const useSide = create<SideState>((set) => ({
    open: false,
    ...NOTHING,
    close: () => {
        const { side, ...last } = useSide.getState();
        if (side) left.set(keyOf(side), workOf(last));
        steps = [];
        set({ open: false, ...NOTHING });
    },
}));

type Work = Pick<SideState, 'songs' | 'to' | 'album' | 'sides' | 'is'>;
const workOf = ({ songs, to, album, sides, is }: Work): Work => ({ songs, to, album, sides, is });
/** What was made of the sides closed since the app began, by their sound. */
const left = new Map<string, Work>();
const keyOf = ({ sound, levels }: Listened): string => `${sound.frames} ${sound.rate} ${levels.peaks.reduce((sum, peak) => sum + peak, 0)}`;

/** What Ctrl+Z goes back to, the last one last. */
let steps: Work[] = [];
/** From here on something else is done: one drag, or the typing in one field, is one step. */
export function beginStep(): void {
    const now = workOf(useSide.getState());
    if (steps.at(-1)?.songs !== now.songs) steps.push(now);
}
export function undoStep(): void {
    const { songs } = useSide.getState();
    let before = steps.pop();
    // A press that changed nothing is no step.
    while (before?.songs === songs) before = steps.pop();
    if (before) useSide.setState(before);
}

const songsAt = ({ from, at }: Cuts, called: SleeveSide['songs'] = []): SideSong[] =>
    [from, ...at].map((start, n) => ({ from: start, title: called[n]?.title ?? '', artist: called[n]?.artist ?? '' }));

/** Open a side: `read` gives its takes in their order. */
export async function openSide(read: () => Promise<Uint8Array[]>): Promise<void> {
    useSide.getState().close();
    useSide.setState({ open: true });
    // Another may be opened before this one is read.
    const mine = {};
    now = mine;
    const isStill = () => now === mine && useSide.getState().open;
    try {
        const sound = new SideSound(await read());
        const levels = await sound.levels();
        if (!isStill()) return;
        const found = pausesOf(levels.quiet);
        const cuts = cutByPauses(found);
        const side = { sound, levels, found };
        useSide.setState({ side, ...(left.get(keyOf(side)) ?? { songs: songsAt(cuts), to: cuts.to }) });
    } catch (error) {
        if (isStill()) useSide.setState({ why: error instanceof Error ? error.message : String(error) });
    }
}
let now: object | null = null;

/** A take this large was cut off where its file was full: the next one goes on with it. */
const FULL = BLOB_MAX * 0.99;

/** Open what a recorder took last, with the takes it goes on from. */
export function openTakes(session: CoreSession, takes: ReadonlyArray<{ constant: string }>): Promise<void> {
    return openSide(async () => {
        const read = async (constant: string) => {
            const bytes = await keptBytes(session, parseBlobRef(constant)?.hash ?? '');
            if (!bytes) throw new Error('The take cannot be read');
            return bytes;
        };
        const sizes = new Map((await session.blobs())?.map(({ hash, size }) => [hash, size]));
        const all = [await read(takes.at(-1)!.constant)];
        for (let n = takes.length - 2; n >= 0 && (sizes.get(parseBlobRef(takes[n]!.constant)?.hash ?? '') ?? 0) >= FULL; n--) all.unshift(await read(takes[n]!.constant));
        return all;
    });
}

/** Cut a side as a sleeve says, and call its songs so. */
function cutAs(side: Listened, { songs }: SleeveSide): { songs: SideSong[]; to: number; off: number } {
    const lengths = songs.map(({ seconds }) => seconds);
    if (lengths.every((length) => length > 0)) {
        const { cuts, off } = cutBySleeve(side.found, lengths);
        return { songs: songsAt(cuts, songs), to: cuts.to, off };
    }
    // Nobody wrote down how long they are: the surest pauses, as many as there are songs.
    const cuts = cutByPauses(side.found);
    return { songs: songsAt(cuts, songs), to: cuts.to, off: 10 + Math.abs(cuts.at.length + 1 - songs.length) };
}

/** Lay the sides of a record beside this one, and take the one that fits. */
export function laySleeve(album: string, sides: readonly SleeveSide[]): void {
    const { side } = useSide.getState();
    if (!side || !sides.length) return;
    beginStep();
    const fits = sides.map((one) => cutAs(side, one));
    const is = fits.reduce((best, { off }, n) => (off < fits[best]!.off ? n : best), 0);
    useSide.setState({ album, sides, is, songs: fits[is]!.songs, to: fits[is]!.to });
}
/** Take another side of that record. */
export function chooseSide(is: number): void {
    const { side, sides } = useSide.getState();
    if (!side || !sides[is]) return;
    beginStep();
    const { songs, to } = cutAs(side, sides[is]);
    useSide.setState({ is, songs, to });
}

// ---- by hand ---------------------------------------------------------------------------

/** No song is shorter than this, in seconds. */
const SHORTEST = 2;

/** Have a song begin elsewhere, between the one before and the one after. */
export function moveSong(n: number, from: number): void {
    const { songs, to } = useSide.getState();
    if (!songs[n]) return;
    const least = n ? songs[n - 1]!.from + SHORTEST : 0;
    const most = (songs[n + 1]?.from ?? to) - SHORTEST;
    useSide.setState({ songs: songs.map((song, m) => (m === n ? { ...song, from: Math.max(least, Math.min(most, from)) } : song)) });
}
/** Have a song begin here, where none does. */
export function addSong(from: number): void {
    const { songs, to } = useSide.getState();
    if (from <= SHORTEST || from >= to - SHORTEST || songs.some((song) => Math.abs(song.from - from) < SHORTEST)) return;
    beginStep();
    const before = songs.filter((song) => song.from < from);
    useSide.setState({ songs: [...before, { from, title: '', artist: before.at(-1)?.artist ?? songs[0]?.artist ?? '' }, ...songs.slice(before.length)] });
}
/** Take a song together with the one before it, or the first one off the side. */
export function joinSong(n: number): void {
    const { songs } = useSide.getState();
    if (songs.length < 2) return;
    beginStep();
    useSide.setState({ songs: songs.filter((_, m) => m !== n) });
}
/** Call a song something else. An artist is mostly the artist of all of them. */
export function callSong(n: number, said: Partial<Pick<SideSong, 'title' | 'artist'>>): void {
    const { songs } = useSide.getState();
    const was = songs[n]?.artist;
    useSide.setState({ songs: songs.map((song, m) => (m === n ? { ...song, ...said } : said.artist !== undefined && song.artist === was ? { ...song, artist: said.artist } : song)) });
}

/** Each song as it is written: without the groove after it. */
export function partsOf({ side, songs, to }: Pick<SideState, 'side' | 'songs' | 'to'>): Array<SideSong & { to: number }> {
    if (!side || !songs.length) return [];
    const parts = songsOf({ from: songs[0]!.from, to, at: songs.slice(1).map(({ from }) => from) }, side.found.pauses);
    return songs.map((song, n) => ({ ...song, to: parts[n]!.to }));
}
