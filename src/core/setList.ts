/**
 * The set: the projects a person plays one after another, in their order, and
 * the way from one to the next without silence.
 *
 * The next song is made ready while this one plays (`next "<patch>"`), so a
 * press changes to it at once. While a transport plays, the press waits for the
 * line a jump within the song waits for too (`nextLine`), and a second press
 * calls it off. The engine changes the songs (`core/docs/live.md`, "From one song to the next");
 * the desktop app hears it and has the page follow.
 *
 * The order belongs to this computer, not to a project: it is kept here.
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { useCoreRuntime } from './coreRuntime';
import { inWebCore } from './coreSwitch';
import { firstTransport, parseTransportLine } from './coreTransport';
import { earlyKeys } from './nextPage';
import { takePadsAlong } from './padsAlong';
import { formatNumber, quoteText, unquoteText } from './protocol';
import { nextLine } from './songGrid';
import { partsOf } from '../song/sections';
import { timebase } from '../song/time';
import { useWebProject } from './web/webProjectStore';
import { useArrangementStore } from '../store/arrangementStore';
import { matchesKeyCombo, UNBOUND_KEY, useKeybindingsStore } from '../store/keybindingsStore';

/** A project of the set: its patch, as the app names it, and its name for people. */
export interface SetSong {
    id: string;
    name: string;
    /** The patch as the engine names it, where that is another path: a folder may be a link to one. */
    path?: string;
}

/** Whether a song is the patch that is served. */
export const isPatch = (song: SetSong, patch: string | null): boolean => patch !== null && (song.id === patch || song.path === patch);

/** Where a song of the set that was pressed waits for its line, in milliseconds of `performance.now()`; with nothing playing it comes at once. */
interface Waits {
    from: number;
    until: number;
}

interface SetView {
    songs: SetSong[];
    /** The song of the set that was played last: the next one comes after it, also when another was played between. */
    last: string | null;
    /** What the engine makes ready or has ready. */
    ready: { id: string; opens: boolean } | null;
    /** What was pressed, until it plays or is called off. */
    pressed: SetSong | null;
    waits: Waits | null;
    /** A song that could not be opened, why, and whether a person had pressed it. */
    failed: { id: string; why: string; pressed: boolean } | null;
}

const KEPT = 'openjammer-set';

function kept(): Pick<SetView, 'songs' | 'last'> {
    try {
        const said = JSON.parse(localStorage.getItem(KEPT) ?? '{}') as { songs?: unknown; last?: unknown };
        const songs = Array.isArray(said.songs) ? said.songs.filter((s): s is SetSong => typeof s?.id === 'string' && typeof s?.name === 'string') : [];
        return { songs, last: typeof said.last === 'string' ? said.last : null };
    } catch {
        return { songs: [], last: null };
    }
}

export const useSetList = create<SetView>(() => ({ ...kept(), ready: null, pressed: null, waits: null, failed: null }));

useSetList.subscribe(({ songs, last }, before) => {
    if (songs === before.songs && last === before.last) return;
    try {
        localStorage.setItem(KEPT, JSON.stringify({ songs, last }));
    } catch {
        // No storage: the set is there until the page closes.
    }
});

/** The project that plays now: its patch, or in a page the project it keeps. */
export const playsNow = (): string | null => (inWebCore() ? useWebProject.getState().id : useCoreRuntime.getState().engine?.patch) || null;

/** The song `by` places from the one that plays, or from the one of the set that was played last. */
export function songBeside(songs: readonly SetSong[], now: string | null, last: string | null, by: 1 | -1): SetSong | null {
    const place = (patch: string | null) => songs.findIndex((song) => isPatch(song, patch));
    const at = place(now);
    if (at >= 0) return songs[at + by] ?? null;
    // A song from outside the set plays: the set goes on where it was left.
    const left = place(last);
    if (left < 0) return by > 0 ? songs[0] ?? null : null;
    return songs[by > 0 ? left + 1 : left] ?? null;
}

/** Put a song at the end of the set. The first one brings the project that plays along, before it. */
export function addSong(song: SetSong, plays: SetSong | null): void {
    useSetList.setState(({ songs }) => {
        const begun = songs.length || !plays || isPatch(song, plays.id) ? songs : [plays];
        return begun.some(({ id }) => id === song.id) ? {} : { songs: [...begun, song], failed: null };
    });
}

export function removeSong(id: string): void {
    // One song is no set.
    useSetList.setState(({ songs }) => {
        const left = songs.filter((song) => song.id !== id);
        return { songs: left.length < 2 ? [] : left };
    });
}

/** The order with `song` right before or after `beside`, which is in it; two songs brought together begin a set. */
export function besideIn(songs: readonly SetSong[], song: SetSong, beside: SetSong, after: boolean): readonly SetSong[] {
    if (!songs.length) return after ? [beside, song] : [song, beside];
    const others = songs.filter(({ id }) => id !== song.id);
    const at = others.findIndex(({ id }) => id === beside.id);
    return at < 0 ? songs : [...others.slice(0, at + Number(after)), song, ...others.slice(at + Number(after))];
}

/** Bring a song beside another one: into the set, or to another place in it. */
export function putBeside(song: SetSong, beside: SetSong, after: boolean): void {
    useSetList.setState(({ songs }) => ({ songs: [...besideIn(songs, song, beside, after)], failed: null }));
}

/** Give a song another place in the order. */
export function moveSong(id: string, to: number): void {
    useSetList.setState(({ songs }) => {
        const song = songs.find((s) => s.id === id);
        if (!song) return {};
        const others = songs.filter((s) => s !== song);
        const at = Math.max(0, Math.min(others.length, to));
        return songs[at] === song ? {} : { songs: [...others.slice(0, at), song, ...others.slice(at)] };
    });
}

/** The engine's conversation, and what it was last asked to make ready: it answers with the whole path of it. */
let session: CoreSession | null = null;
let asked: { id: string; path: string | null } | null = null;
/** The engine's last word on what comes next. */
let said: { is: string; path: string; why: string } | null = null;
/** The change was asked for: the engine's word is waited for. */
let going = false;
/** Another song plays, and its page is about to take the place of this one: what is pressed now is for that page. */
let leaving = false;
const PRESSED = 'openjammer.set-pressed';

/** The song that was pressed as the page before went. */
function pressedBefore(): SetSong | null {
    try {
        const kept = sessionStorage.getItem(PRESSED);
        sessionStorage.removeItem(PRESSED);
        return kept ? (JSON.parse(kept) as SetSong) : null;
    } catch {
        return null;
    }
}

/** Ask the engine for the song that was pressed, or else for the one that comes next. A page's engine makes none ready: it opens another project anew. */
function prepare(): void {
    if (inWebCore()) return;
    if (!session || session.status !== 'live' || going || leaving) return;
    const { songs, last, ready, pressed, failed } = useSetList.getState();
    const now = playsNow();
    if (!now) return;
    const wanted = pressed ?? songBeside(songs, now, last, 1);
    if (!wanted || isPatch(wanted, now) || (wanted.id === failed?.id && !pressed)) {
        if (!asked) return;
        asked = null;
        useSetList.setState({ ready: null });
        void session.request('next off');
        return;
    }
    if (asked?.id === wanted.id) {
        if (pressed && ready && !ready.opens) void go(session, wanted);
        return;
    }
    const mine = { id: wanted.id, path: null as string | null };
    asked = mine;
    useSetList.setState({ ready: { id: wanted.id, opens: true } });
    void session.request(`next ${quoteText(wanted.id)}`).then(({ ok, reasons, gone }) => {
        if (gone || asked !== mine) return;
        if (!ok) return fails(mine.id, reasons.join('; '));
        // It names the patch right before its `ok`: a word on one asked for before is not mistaken for it.
        if (!said) return;
        mine.path = said.path;
        const { songs } = useSetList.getState();
        const other = songs.find((song) => song.id === mine.id && !isPatch(song, mine.path));
        if (other) useSetList.setState({ songs: songs.map((song) => (song === other ? { ...song, path: said!.path } : song)) });
        hear();
    });
}

/** Take in what the engine said of the song that was asked for. */
function hear(): void {
    if (!asked?.path || !said || said.is === 'on' || leaving) return;
    const { id } = asked;
    if (said.path !== asked.path) {
        // Another page or program chose what comes next. It is asked for again when it is
        // pressed, and not by itself: two pages would take the place from each other for ever.
        asked = null;
        going = false;
        useSetList.setState({ ready: null, pressed: null, waits: null });
        return;
    }
    if (said.is === 'failed') return fails(id, said.why);
    useSetList.setState({ ready: { id, opens: said.is === 'opens' } });
    if (said.is === 'ready') prepare();
}

function fails(id: string, why: string): void {
    asked = null;
    going = false;
    console.warn(`[core] the next song cannot be played: ${why}`);
    const pressed = useSetList.getState().pressed?.id === id;
    useSetList.setState({ failed: { id, why, pressed }, ready: null, pressed: null, waits: null });
}

/** Half a beat at least to come to a line, or the next one. */
const COMES = 0.5;

/** The beat a song that comes now waits for, and in how many milliseconds; null while nothing plays. */
async function line(on: CoreSession): Promise<{ beat: number; ms: number } | null> {
    const node = firstTransport(on.patch);
    if (!node) return null;
    const { lines } = await on.transport('', node);
    const said = lines.find(({ head }) => head === 'transport');
    const status = said && parseTransportLine(said.rest);
    if (status?.state !== 'playing') return null;
    const { arrangement, loopEnabled } = useArrangementStore.getState();
    const tb = timebase(arrangement ?? { timeSignature: status.meter, tempoBpm: status.bpm });
    const beat = nextLine((status.position + COMES) * tb.ppq, tb, arrangement ? partsOf(arrangement, loopEnabled) : []) / tb.ppq;
    return { beat, ms: ((beat - status.position) * 60_000) / status.bpm };
}

/** Change to the song that is ready. */
async function go(on: CoreSession, song: SetSong): Promise<void> {
    going = true;
    const inSet = useSetList.getState().songs.some(({ id }) => id === song.id);
    // A project opened from a menu comes at once: only a song of the set begins on a line.
    const at = inSet ? await line(on) : null;
    if (useSetList.getState().pressed?.id !== song.id) {
        // Called off in this moment, or another was pressed.
        going = false;
        prepare();
        return;
    }
    if (inSet) {
        const from = performance.now();
        useSetList.setState({ waits: { from, until: from + (at?.ms ?? 0) } });
    }
    takePadsAlong(on, inSet);
    // It says which one is meant: another program may have changed what comes next.
    const { ok, reasons, gone } = await on.request(`next go ${quoteText(asked?.path ?? song.id)}${at ? ` play at ${formatNumber(at.beat)}` : ''}`);
    if (!ok && !gone && !leaving && useSetList.getState().pressed?.id === song.id) fails(song.id, reasons.join('; '));
}

/** Play another project: as soon as it is ready, a song of the set on the next line. Pressed again before then, it is called off. */
export function goToSong(song: SetSong): void {
    const { pressed } = useSetList.getState();
    if (inWebCore()) {
        if (pressed || isPatch(song, playsNow())) return;
        useSetList.setState({ pressed: song, failed: null });
        if (session) takePadsAlong(session, useSetList.getState().songs.includes(song));
        void useWebProject.getState().actions?.open(song.id).catch((error: unknown) => fails(song.id, error instanceof Error ? error.message : String(error)));
        return;
    }
    if (pressed?.id === song.id) {
        const waits = going;
        going = false;
        useSetList.setState({ pressed: null, waits: null });
        if (waits) void session?.request('next stay');
        prepare();
        return;
    }
    if (isPatch(song, playsNow())) return;
    if (pressed && going) void session?.request('next stay');
    going = false;
    useSetList.setState({ pressed: song, waits: null, failed: null });
    // Of the next song and another part of this one, what was pressed last comes.
    const { comesNext, goOn } = useArrangementStore.getState();
    if (comesNext) goOn(null);
    prepare();
}

/** Play another project, and whether it came: it does not when it cannot be opened, which is said, or is called off. */
export function comesOn(song: SetSong): Promise<boolean> {
    if (useSetList.getState().pressed?.id !== song.id) goToSong(song);
    if (!useSetList.getState().pressed) return Promise.resolve(true);
    return new Promise((came) => {
        const off = useSetList.subscribe(({ pressed }) => {
            if (pressed?.id === song.id) return;
            off();
            came(leaving);
        });
    });
}

/** The song `by` places on in the set, from what plays. One that was pressed and still waits comes first. */
export function besideNow(by: 1 | -1): SetSong | null {
    const { songs, last, pressed } = useSetList.getState();
    return pressed ?? songBeside(songs, playsNow(), last, by);
}

/** Go on in the set, or back: what the pedal, the keys and a pad do. Either calls off a song that waits. False when there is no such song. */
export function stepSong(by: 1 | -1): boolean {
    const song = besideNow(by);
    if (!song) return false;
    goToSong(song);
    return true;
}

/**
 * The two keys of the set, which a pedal that turns pages sends. While there is
 * a set they are heard before anything else, wherever the hand was last: a dial
 * that was just turned takes them too, and a pedal must not turn it.
 */
function onKey(event: KeyboardEvent): void {
    const { songs, pressed } = useSetList.getState();
    if (!songs.length && !pressed) return;
    const { customBindings, getBinding } = useKeybindingsStore.getState();
    for (const [action, by] of [['set.next', 1], ['set.back', -1]] as const) {
        const keys = getBinding(action);
        if (!keys || customBindings[action]?.key === UNBOUND_KEY || !matchesKeyCombo(event, keys)) continue;
        event.preventDefault();
        event.stopImmediatePropagation();
        // One that is held down says its key again and again: it is one press.
        if (!event.repeat) stepSong(by);
        return;
    }
}

/** Whether the engine that is served can change to another project by itself. */
export const goesOnAlone = (): boolean => session?.status === 'live' && playsNow() !== null;

/** The set goes on after the song that plays, whichever way it came. */
function remember(): void {
    const plays = useSetList.getState().songs.find((song) => isPatch(song, playsNow()));
    if (plays) useSetList.setState({ last: plays.id });
}

/** Hear the engine, and have the next song ready from now on. Returns the way to stop. */
export function attachSetList(on: CoreSession): () => void {
    session = on;
    [asked, said, going, leaving] = [null, null, false, false];
    const offs = [
        on.on('loaded', () => {
            // Another conversation: what was asked in the one before is asked again, and a song
            // that was pressed meanwhile is still wanted.
            [asked, said, going] = [null, null, false];
            useSetList.setState({ ready: null, waits: null });
            remember();
            prepare();
        }),
        on.on('next', (rest) => {
            const [, is, path = '', why = ''] = /^(\w+) ?("(?:[^"\\]|\\.)*")? ?(.*)$/.exec(rest) ?? [];
            said = { is, path: path && unquoteText(path), why: unquoteText(why) };
            hear();
        }),
        useCoreRuntime.subscribe((now, before) => {
            if (now.engine?.patch === before.engine?.patch) return;
            remember();
            if (before.engine?.patch) {
                [asked, going, leaving] = [null, false, true];
                // It is there. Pressed again it is not called off.
                useSetList.setState({ ready: null, pressed: null, waits: null });
            }
            prepare();
        }),
        useWebProject.subscribe((now, before) => { if (now.id !== before.id) remember(); }),
        useSetList.subscribe((now, before) => {
            if (now.songs !== before.songs) prepare();
            if (!leaving || now.pressed === before.pressed) return;
            try {
                if (now.pressed) sessionStorage.setItem(PRESSED, JSON.stringify(now.pressed));
                else sessionStorage.removeItem(PRESSED);
            } catch {
                // No storage: it has to be pressed again.
            }
        }),
    ];
    window.addEventListener('keydown', onKey, true);
    const pressed = pressedBefore();
    if (pressed) goToSong(pressed);
    earlyKeys().forEach(onKey);
    if (on.status === 'live') prepare();
    return () => {
        window.removeEventListener('keydown', onKey, true);
        for (const off of offs) off();
        if (session === on) session = null;
        useSetList.setState({ ready: null, pressed: null, waits: null });
    };
}
