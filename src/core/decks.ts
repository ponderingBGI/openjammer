/**
 * From what plays into the next song, as edits of the patch (`audio.decks`,
 * `core/kinds/audio.decks/README.md`): where a song's row is, or how it gets
 * one. What plays by itself (a song, a loop, a pattern, the song's own tracks,
 * a tone) becomes the first row, through one mix; what is played by hand stays
 * where it is, straight to the speaker. Also what follows from what a Decks
 * says of itself. No page and no engine here: `decksRun.ts` does it.
 */

import { DEFAULT_PPQ } from '../song/time';
import { TRACK_KIND, TRANSPORT_KIND } from './backstage';
import { jointsOf, wiresInto } from './joins';
import { parseBlobRef } from './coreLive';
import { keptBars } from './keptName';
import { isInstrument } from './keyboardInHand';
import { PLAYABLE_KINDS } from './coreKeys';
import { effectOf, isNotes, isSound, kindOf, only } from './passes';
import { PLAYER, silentAlone, waitsForSong } from './playsAtOnce';
import { freeId, type CoreModel } from './projection';
import { splitRef, type CoreDoc } from './protocol';

export const DECKS = 'audio.decks';
const ROWS = 8;
/** Every row, from 1. */
export const DECK_ROWS = Array.from({ length: ROWS }, (_, i) => i + 1);
export const rowInput = (row: number) => `in${row}`;
/** The trigger of its own that brings a row in, for a pad. */
export const rowGo = (row: number) => `go${row}`;
export const rowLevel = (row: number) => `level${row}`;
/** How long a change may be, in bars. */
export const LENGTHS = [4, 8, 16, 32] as const;
/** As many bars as the longest change, and a little more, lie before a hand that pulls. */
export const SHOWN = 36;
/** With fewer the hand is back at the button. */
const LEAST = 2;
/** The length a hand pulls to, `along` the bars that are shown, from 0 to 1; 0 where it lets go of the idea. */
export function lengthAt(along: number): number {
    const bars = along * SHOWN;
    if (bars < LEAST) return 0;
    const off = (length: number) => Math.abs(Math.log(length / bars));
    return LENGTHS.reduce<number>((best, length) => (off(length) < off(best) ? length : best), LENGTHS[0]);
}
/** What `bars` and `start` are unless set: `kind.oj`. */
export const BARS = 16;
const PHRASE = 3;
const PLAYER_START = 2;
/** `start` of a player that is unheard until its row comes: it runs from now on. */
export const AT_ONCE = 0;
/** The kinds that hear the world, and make no sound of their own. */
const MICROPHONE = 'audio.in';
const LOOPER = 'audio.looper';

/** Songs let go on a Decks, each for the next row that is free, where a press brings it in; with none free one is a card like any other. */
export function onRows<One extends { kind: string; set?: string }>(patch: CoreDoc, decks: string, made: readonly One[]): Array<One & { into?: string }> {
    const free = DECK_ROWS.map((row) => `${decks}.${rowInput(row)}`).filter((input) => !patch.wires.has(input));
    // The song and the change begin on the same line.
    const start = `start=${startOf(patch, decks)}`;
    return made.map((one) => {
        const into = one.kind === PLAYER ? free.shift() : undefined;
        return into ? { ...one, set: [...(one.set ?? '').split(' ').filter((set) => set && !set.startsWith('start=')), start].join(' '), into } : one;
    });
}

/** Whether a player starts by itself: the numbers of its `start` and the Decks'. */
export const startOf = (patch: CoreDoc, node: string): number => {
    const { kind, sets } = patch.nodes.get(node) ?? {};
    return Number(sets?.get('start') ?? (kind === DECKS ? PHRASE : PLAYER_START));
};

/** Every node that is heard in the output `from`, or turns something there. */
export function behind(patch: CoreDoc, from: string): Set<string> {
    const seen = new Set<string>();
    const left = [splitRef(from)[0]];
    const into = new Map<string, string[]>();
    for (const [to, source] of patch.wires) {
        const node = splitRef(to)[0];
        into.set(node, [...(into.get(node) ?? []), splitRef(source)[0]]);
    }
    for (let at = left.pop(); at !== undefined; at = left.pop()) {
        if (seen.has(at)) continue;
        seen.add(at);
        left.push(...(into.get(at) ?? []));
    }
    return seen;
}

/** Whether a player goes round bars that were kept from the speaker: all that sounded is in them, so they take its place. */
export function isKept(patch: CoreDoc, player: string): boolean {
    const { kind, sets } = patch.nodes.get(player) ?? {};
    return kind === PLAYER && Number(sets?.get('repeat') ?? 0) >= 0.5 && keptBars(parseBlobRef(sets?.get('song') ?? '')?.name ?? '') > 0;
}

/** The players that are heard in a row. */
export function playersIn(patch: CoreDoc, decks: string, row: number): string[] {
    const from = patch.wires.get(`${decks}.${rowInput(row)}`);
    return from ? [...behind(patch, from)].filter((node) => patch.nodes.get(node)?.kind === PLAYER) : [];
}

/**
 * What a row is called by: the songs in it, else what sounds there, seen
 * through what is done to it (an echo, a filter) and through a mix.
 */
export function namesRow(model: CoreModel, input: string): string[] {
    const { patch } = model;
    const from = patch.wires.get(input);
    if (!from) return [];
    const songs = [...behind(patch, from)].filter((node) => patch.nodes.get(node)?.kind === PLAYER);
    if (songs.length) return songs;
    const joints = jointsOf(patch);
    const names = (input: string, depth: number): string[] => wiresInto(patch, input, joints).flatMap(({ from }) => {
        const [node] = splitRef(from);
        const into = depth > 0 ? effectOf(kindOf(model, node))?.in.name : undefined;
        const within = into ? names(`${node}.${into}`, depth - 1) : [];
        return within.length ? within : [node];
    });
    return [...new Set(names(input, patch.nodes.size))];
}

/** The row of a Decks a sound goes into, through whatever effects. */
export function rowOf(patch: CoreDoc, node: string): { decks: string; row: number } | null {
    for (const [decks, { kind }] of patch.nodes) {
        if (kind !== DECKS) continue;
        const row = DECK_ROWS.find((row) => {
            const from = patch.wires.get(`${decks}.${rowInput(row)}`);
            return from && behind(patch, from).has(node);
        });
        if (row) return { decks, row };
    }
    return null;
}

/**
 * Whether a sound goes on with no hand on it. `sounding` are the nodes that
 * play now of those whose kind does not say it: players, loopers that hold a
 * loop, tracks of the song with something still to come. The clock counts where
 * it strikes something, and not for the tracks that go by it.
 */
export function playsAlone(model: CoreModel, from: string, sounding: ReadonlySet<string>): boolean {
    const all = behind(model.patch, from);
    const strikes = (clock: string) => [...model.patch.wires].some(([to, by]) => {
        const struck = splitRef(to)[0];
        return splitRef(by)[0] === clock && all.has(struck) && model.patch.nodes.get(struck)!.kind !== TRACK_KIND && !kindOf(model, struck)?.in.some(isNotes);
    });
    return [...all].some((node) => {
        const id = model.patch.nodes.get(node)!.kind;
        const kind = kindOf(model, node);
        if (id === PLAYER || id === LOOPER || id === TRACK_KIND) return sounding.has(node);
        if (id === TRANSPORT_KIND) return strikes(node);
        if (waitsForSong(kind)) return true;
        const tone = kind?.out.some(isSound) && !kind.in.some(isSound) && !isInstrument(kind);
        return Boolean(tone && id !== MICROPHONE && !PLAYABLE_KINDS.has(id) && !silentAlone(kind));
    });
}

/** The tracks of the song that have something from this beat on, or anywhere while the song goes round: a phrase that is over sounds no more. */
export function tracksToCome(song: CoreDoc, beat: number, round: boolean): string[] {
    const all = [...song.nodes.values()];
    const ppq = Number(all.find(({ kind }) => kind === 'song')?.sets.get('ppq') ?? DEFAULT_PPQ);
    const end = (sets: ReadonlyMap<string, string>) => Number(sets.get('at') ?? 0) + Number(sets.get('len') ?? Infinity);
    return all.flatMap(({ kind, sets }) => (kind === 'clip' && (round || end(sets) > beat * ppq) ? [(sets.get('track') ?? '').replace(/^"|"$/g, '')] : []));
}

export interface Bringing {
    /** Patch text for `planEdit`; none when the song is in its row already. */
    lines: string[];
    decks: string;
    row: number;
    /** The Decks is new. */
    made: boolean;
    /** It comes whole on the next bar: a loop in place of what it was kept from. */
    cut: boolean;
}

/** What a Decks says of itself. */
export interface DecksSaid {
    front: number;
    coming: number;
    waiting: number;
    progress: number;
}

/**
 * The edit that brings a song in over so many bars, or as its Decks is set
 * (null), or null when nothing plays that it could come after, or there is no
 * one place for it. A loop that was kept takes over from all that plays by
 * itself, and what it replaces goes on in its row. `said` is what
 * each Decks says now.
 */
export function bringing(model: CoreModel, claimed: ReadonlySet<string>, player: string, bars: number | null, sounding: ReadonlySet<string>, said: (decks: string) => DecksSaid | undefined): Bringing | null {
    const { patch } = model;
    const kept = isKept(patch, player);
    const cut = kept && bars === null;
    const sets = (decks: string, made: boolean) => {
        const start = kept ? AT_ONCE : made ? PHRASE : startOf(patch, decks);
        return [
            ...(bars !== null && !made && Number(patch.nodes.get(decks)!.sets.get('bars') ?? BARS) !== bars ? [`set ${decks}.bars ${bars}`] : []),
            // The song and the change begin on the same line.
            ...(startOf(patch, player) !== start ? [`set ${player}.start ${start}`] : []),
        ];
    };
    const there = rowOf(patch, player);
    if (there) return { ...there, lines: sets(there.decks, false), made: false, cut };

    const place = placeOf(model, player);
    if (!place) return null;
    const { input, mine, others } = place;
    const leave = mine ? [`unwire ${mine} -> ${input}`] : [];
    const from = mine ?? `${player}.audio`;

    const decks = others.map((from) => splitRef(from)[0]).find((node) => patch.nodes.get(node)?.kind === DECKS);
    if (decks) {
        const taken = (row: number) => patch.wires.get(`${decks}.${rowInput(row)}`);
        const { front = 0, coming = 0, waiting = 0 } = said(decks) ?? {};
        const row = DECK_ROWS.find((row) => !taken(row)) ?? DECK_ROWS.find((row) => ![front, coming, waiting].includes(row) && !playsAlone(model, taken(row)!, sounding));
        if (!row) return null;
        const old = taken(row);
        // One that is over makes room, and goes back to where it was heard before it had a row.
        const room = old ? [`unwire ${decks}.${rowInput(row)}`, `wire ${old} -> ${input}`] : [];
        // What plays beside the Decks is in the loop too: it goes on in the row it was heard with.
        const beside = cut && front ? others.filter((from) => splitRef(from)[0] !== decks && playsAlone(model, from, sounding)) : [];
        const under = beside.flatMap((from) => [`unwire ${from} -> ${input}`, `wire ${from} -> ${decks}.${rowInput(front)}`]);
        return { decks, row, made: false, cut, lines: [...room, ...under, ...leave, `wire ${from} -> ${decks}.${rowInput(row)}`, ...sets(decks, false)] };
    }

    const before = others.filter((from) => playsAlone(model, from, sounding));
    if (!before.length) return null;
    const id = freeId(model, DECKS, claimed);
    return {
        decks: id,
        row: 2,
        made: true,
        cut,
        lines: [
            `node ${id} ${DECKS}${bars === null || bars === BARS ? '' : ` bars=${bars}`}`,
            ...before.map((from) => `unwire ${from} -> ${input}`),
            ...leave,
            ...before.map((from) => `wire ${from} -> ${id}.${rowInput(1)}`),
            `wire ${from} -> ${id}.${rowInput(2)}`,
            `wire ${id}.audio -> ${input}`,
            ...sets(id, true),
        ],
    };
}

/**
 * Where all that plays is added up on its way to the speaker: before what is
 * done to all of it (a limiter, a room), the input, the output there that the
 * song is heard in, and the others.
 */
function placeOf(model: CoreModel, player: string): { input: string; mine?: string; others: string[] } | null {
    const { patch } = model;
    const joints = jointsOf(patch);
    const speakers = [...patch.nodes].filter(([, { kind }]) => kind === 'audio.out').map(([node]) => `${node}.audio`);
    const at = (input: string) => {
        const sources = wiresInto(patch, input, joints).map(({ from }) => from);
        const mine = sources.find((from) => behind(patch, from).has(player));
        return { input, mine, others: sources.filter((from) => from !== mine) };
    };
    let place = at(speakers.find((speaker) => at(speaker).mine) ?? only(speakers) ?? '');
    for (let depth = 0; depth < patch.nodes.size && !place.others.length && place.mine; depth++) {
        const node = splitRef(place.mine)[0];
        const into = node === player ? undefined : effectOf(kindOf(model, node))?.in.name;
        if (!into) break;
        place = at(`${node}.${into}`);
    }
    // One effect over everything, with the song beside it or not yet wired.
    return place.others.length ? place : null;
}

/** What follows when a Decks says something new. */
export interface Follows {
    /** The row whose song is to start. */
    play?: number;
    /** The row whose lows just came in: its tempo is the one to go to. */
    lead?: number;
    /** It rests now. */
    rests?: boolean;
}

export function follows(was: DecksSaid, now: DecksSaid): Follows {
    // A cut may be over before it is said that it comes.
    const [called] = [now.coming, now.waiting, now.front].filter((row) => row && row !== was.coming && row !== was.waiting && row !== was.front);
    const lead = now.coming > 0 && now.progress >= 0.5 && (was.coming !== now.coming || was.progress < 0.5);
    const moves = (said: DecksSaid) => said.coming > 0 || said.waiting > 0;
    return {
        ...(called ? { play: called } : {}),
        ...(lead ? { lead: now.coming } : {}),
        ...(!moves(now) && (moves(was) || was.front !== now.front) ? { rests: true } : {}),
    };
}

/** The tempo of a song as the set plays it, half or double where that is nearer. */
export function tempoFor(own: number, now: number): number {
    const nearest = [own, own * 2, own / 2].sort((a, b) => Math.abs(Math.log(a / now)) - Math.abs(Math.log(b / now)));
    return own > 0 && now > 0 ? nearest[0]! : 0;
}

/** Further apart than this, two tempi are not brought together within a change. */
const NEAR = 0.08;
/** Beats a set that is further away takes for each hundredth. */
const SLOWLY = 2;

/** How a set goes to a song's tempo: within the `left` beats of the change, or so many beats after it. */
export function glideTo(target: number, now: number, left: number): { beats: number; after: boolean } | null {
    const apart = Math.abs(target / now - 1);
    if (!(target > 0) || !(now > 0) || apart < 1e-5) return null;
    return apart > NEAR ? { beats: Math.ceil(apart * 100 * SLOWLY), after: true } : { beats: Math.max(1, Math.floor(left)), after: false };
}
