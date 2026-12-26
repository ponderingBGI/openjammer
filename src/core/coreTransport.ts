/**
 * The patch's transport, as the top pill plays it on the core.
 *
 * A served patch may hold a `ctl.transport` node: its clock of beats. When it
 * does, the pill's play button and Space play and pause THAT (the first one,
 * if there are several), its tempo is the transport's own and an edit of it is
 * an op on the node's `bpm`, undone like any other edit, and its readout is the
 * transport's bar and beat. Without one, the pill keeps holding and giving back
 * the engine's sound card (`toggleCoreSound`).
 *
 * The truth is the engine's: a `transport <node> ...` line is said to every
 * client whenever a transport plays, pauses, stops, seeks or changes tempo or
 * meter, so a second canvas or `oj tell` moving it shows here at once. What
 * this page asked for shows ahead of that line (`asked`), and is dropped when
 * the engine refuses it, or says anything once it has taken it. A line said
 * before then is older than the request, and drops it only if it agrees.
 */

import { useEffect, useMemo, type RefObject } from 'react';
import { create } from 'zustand';
import type { CoreAnswer, CoreSession } from './CoreSession';
import type { CoreGraphBinding } from './coreGraph';
import { holdCoreSound, toggleCoreSound, useCoreLive } from './coreLiveStore';
import { useCoreRuntime } from './coreRuntime';
import { useCoreValue } from './useCoreValue';
import { PLAYABLE_KINDS } from './coreKeys';
import { formatNumber, splitRef, type CoreDoc, type Kind } from './protocol';
import { DECKS } from './decks';
import { PLAYER, silentAlone, waitsForSong } from './playsAtOnce';
import { TRACK_KIND, TRANSPORT_KIND } from './backstage';
import { AUDIO_IN_KIND } from './nodeKeys';
import { settledOps } from './settledOps';
import { HINTS } from '../hints';
import { leader, machineName, nextWay, setCoreClock, useCoreClock } from './coreClock';
import { setCoreLink, useCoreLink } from './coreLink';
import { songOpening, songTransportDriven, transportAwaitingEngine, useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { openLanes } from '../song/beginSong';
import { playSong, showsInk } from '../song/playInk';
import { writeText } from '../utils/writeText';
import type { TransportInTime, TransportTempo } from '@openjammer/oj-ui';

export { TRANSPORT_KIND };

/** What a transport is doing, as its status line says. */
export type CoreTransportState = 'playing' | 'paused' | 'stopped' | 'counting' | 'waiting';

/** One `transport <node> ...` status line, read. */
export interface CoreTransportStatus {
    node: string;
    state: CoreTransportState;
    /** Beats from the start (beat 0 is the first beat of bar 1). */
    position: number;
    bar: number;
    beat: number;
    bpm: number;
    /** Beats in a bar and the note that is one, `3/4` as `[3, 4]`. */
    meter: [number, number];
    /** Whether a tempo map sets the time. */
    map: boolean;
    /** Whether it goes round a loop. */
    loop: boolean;
    /** Where it goes next, and the beat it goes there on. */
    goes?: { to: number; at: number };
}

const STATES = new Set<CoreTransportState>(['playing', 'paused', 'stopped', 'counting', 'waiting']);

/** Read the words after `transport ` in a status line. `null` when it is not one. */
export function parseTransportLine(rest: string): CoreTransportStatus | null {
    const [node, state, ...pairs] = rest.trim().split(/\s+/);
    if (!node || !STATES.has(state as CoreTransportState)) return null;
    const fields = new Map(pairs.map((pair) => {
        const at = pair.indexOf('=');
        return at < 0 ? [pair, ''] : [pair.slice(0, at), pair.slice(at + 1)];
    }));
    const number = (key: string, fallback: number) => {
        const value = Number(fields.get(key));
        return fields.has(key) && Number.isFinite(value) ? value : fallback;
    };
    const [to, at] = (fields.get('goes') ?? '').split('@').map(Number);
    const [n, d] = (fields.get('meter') ?? '4/4').split('/').map(Number);
    return {
        node,
        state: state as CoreTransportState,
        position: number('position', 0),
        bar: number('bar', 1),
        beat: number('beat', 1),
        bpm: number('bpm', 120),
        meter: [Number.isFinite(n) && n! > 0 ? n! : 4, Number.isFinite(d) && d! > 0 ? d! : 4],
        map: fields.get('map') === 'given',
        loop: (fields.get('loop') ?? 'off') !== 'off',
        goes: Number.isFinite(to) && Number.isFinite(at) ? { to: to!, at: at! } : undefined,
    };
}

/** Where the patch's transport is, as the engine says now. Null without one. */
export async function transportNow(session: CoreSession): Promise<CoreTransportStatus | null> {
    const { node } = useCoreTransport.getState();
    const answer = node ? await session.transport('', node) : null;
    const line = answer?.lines.find((l) => l.head === 'transport');
    return line ? parseTransportLine(line.rest) : null;
}

/** Whether the transport moves: playing, or about to: counting in, or waiting for the bar of those it plays in time with. */
export function isRolling(state: CoreTransportState | undefined): boolean {
    return state === 'playing' || state === 'counting' || state === 'waiting';
}

/** The transport the pill plays: the patch's first `ctl.transport` node, in the order the patch holds them. */
export function firstTransport(patch: CoreDoc): string | null {
    for (const [id, node] of patch.nodes) if (node.kind === TRANSPORT_KIND) return id;
    return null;
}

/**
 * Whether the patch goes on by itself: something in it starts a chain and is
 * not played by a person. A keyboard into a synth is silent until a key is
 * pressed, a drum kit until it is hit, a sample until it is started, Decks
 * until a song is on them and a microphone until someone sings; an oscillator
 * or a clock is not. A slow wave on a dial, like all that only moves values,
 * starts nothing, nor does what presses a speaker's `keep`, nor a track that
 * counts along. With a sequencer that waits for the song, and that nothing
 * else steps, it is Play that starts it, whatever else sounds.
 */
export function soundsByItself(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>): boolean {
    const movesValues = (id: string) => Boolean(kinds.get(patch.nodes.get(id)?.kind ?? '')?.out.every((port) => port.flow === 'value'));
    const fed = new Set<string>();
    const feeding = new Set<string>();
    for (const [to, from] of patch.wires) {
        const source = splitRef(from)[0];
        const [into, port] = splitRef(to);
        if (movesValues(source) || (patch.nodes.get(into)?.kind === 'audio.out' && port !== 'audio') || (patch.nodes.get(into)?.kind === TRACK_KIND && port === 'clock')) continue;
        fed.add(into);
        feeding.add(source);
    }
    const waits = (id: string) => {
        const kind = kinds.get(patch.nodes.get(id)?.kind ?? '');
        return waitsForSong(kind) && !kind!.in.some((port) => port.flow === 'event' && patch.wires.has(`${id}.${port.name}`));
    };
    if ([...feeding].some(waits)) return false;
    return [...feeding].some((id) => {
        const kind = patch.nodes.get(id)?.kind ?? '';
        return !fed.has(id) && !PLAYABLE_KINDS.has(kind) && kind !== AUDIO_IN_KIND && kind !== TRACK_KIND && kind !== DECKS && !silentAlone(kinds.get(kind));
    });
}

/** Whether the transport alone would make something in the patch be heard: a sequencer, a player, decks, a looper, or what goes on anyway. */
function clockIsHeard(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>): boolean {
    return soundsByItself(patch, kinds) || [...patch.nodes.values()].some(({ kind }) => kind === PLAYER || kind === DECKS || kind === 'audio.looper' || waitsForSong(kinds.get(kind)));
}

/** Whether something is heard now with no hand on it: the patch goes on by itself, the song or a sequencer plays, or a player or a looper goes round. */
export async function playsByItself(session: CoreSession): Promise<boolean> {
    const { patch, kinds } = session;
    if (soundsByItself(patch, kinds)) return true;
    const inSong = useArrangementStore.getState().arrangement?.tracks.some(({ clips }) => clips.length) || [...patch.nodes.values()].some(({ kind }) => waitsForSong(kinds.get(kind)));
    if (inSong && transportRolling(useCoreTransport.getState())) return true;
    // A looper that plays says 3, and 4 while a layer is played over it.
    const going = [...patch.nodes].flatMap(([id, { kind }]) => (kind === PLAYER ? [`${id}.playing 1`] : kind === 'audio.looper' ? [`${id}.state 3`, `${id}.state 4`] : []));
    const said = await Promise.all(going.map((one) => session.watch(one.split(' ')[0]!)));
    return said.some(({ lines }, n) => lines.some(({ rest }) => rest === going[n]));
}

/** `bar.beat`, as the old pill shows a song's position. */
export function barBeat(bar: number, beat: number): string {
    return `${Math.max(1, Math.round(bar))}.${Math.max(1, Math.round(beat))}`;
}

/**
 * A typed `bar.beat` (or `bar`) as a seek names it, `3:2`. The engine finds
 * the beat in the meters the transport has, which after a live meter change
 * or under a tempo map are not one meter from the start, so the page does
 * not count beats itself. `null` for text that is not a place.
 */
export function seekPlace(text: string): string | null {
    const match = /^\s*(\d+)(?:[.:](\d+))?\s*$/.exec(text);
    if (!match) return null;
    const bar = Number(match[1]);
    const beat = match[2] === undefined ? 1 : Number(match[2]);
    return bar >= 1 && beat >= 1 ? `${bar}:${beat}` : null;
}

interface CoreTransportView {
    /** The transport the pill plays, or `null` when the patch has none. */
    node: string | null;
    /** What the engine last said of it. */
    status: CoreTransportStatus | null;
    /** What this page asked for and the engine has not said yet: rolling or not. */
    asked: boolean | null;
    /** Whether the patch goes on with no hand on it ({@link soundsByItself}). */
    alone: boolean;
    /** It rolls since the patch was opened, which nobody asked for, and nothing is heard of it. */
    idles?: boolean | undefined;
}

/** How many times a transport the engine does not know yet is asked for again. */
const ASKED_AGAIN = 20;

const EMPTY: CoreTransportView = { node: null, status: null, asked: null, alone: false, idles: undefined };

/** The last play or pause this page asked for, and the last of them the engine answered. */
let askedFor = 0;
let answeredFor = 0;

export const useCoreTransport = create<CoreTransportView>(() => EMPTY);

/** Whether the pill shows the transport rolling: what was asked, else what the engine said. */
export function transportRolling(view: CoreTransportView): boolean {
    return view.asked ?? isRolling(view.status?.state);
}

/**
 * Whether the song plays, for a person: a clock that the engine started with the patch, of which nothing is heard and
 * with no song on it, is not something they play. The button says Play then, and the place is where the playhead stands.
 */
export const isPlayed = (view: CoreTransportView, song: unknown): boolean => transportRolling(view) && !(view.idles && !song);

/**
 * Follow the patch's transport on one session. Returns the function that
 * stops following and clears what was shown.
 */
export function attachCoreTransport(session: CoreSession): () => void {
    let alive = true;
    /** Status lines heard for the pill's transport: a read answered after one is older than it. */
    let heard = 0;
    const read = async (node: string, tries = ASKED_AGAIN) => {
        if (!alive || session.status !== 'live') return;
        const before = heard;
        const answer = await session.transport('', node);
        // The session tells its own answer's line as news too, and that
        // or any newer line has set the status already.
        if (!alive || heard !== before || useCoreTransport.getState().node !== node) return;
        // A transport just made is not known before the patch it is in plays, a moment later.
        if (!answer.ok) {
            if (tries > 0) setTimeout(() => void read(node, tries - 1), 100);
            return;
        }
        const line = answer.lines.find((l) => l.head === 'transport');
        const status = line ? parseTransportLine(line.rest) : null;
        if (status?.node === node) useCoreTransport.setState({ status });
    };
    /** Which transport the pill plays, again: after a load or an edit that adds, removes or re-kinds a node. */
    const choose = () => {
        const node = firstTransport(session.patch);
        if (node === useCoreTransport.getState().node) return;
        useCoreTransport.setState({ node, status: null, asked: null });
        untouched = true;
        if (node) void read(node);
    };
    /** Nobody has started or stopped it since the patch was opened. */
    let untouched = true;
    const idle = () => {
        const view = useCoreTransport.getState();
        if (view.asked !== null || (view.status && !isRolling(view.status.state))) untouched = false;
        const idles = untouched && view.status !== null && !clockIsHeard(session.patch, session.kinds);
        if (idles !== Boolean(view.idles)) useCoreTransport.setState({ idles });
    };
    const listen = () => {
        useCoreTransport.setState({ alone: soundsByItself(session.patch, session.kinds) });
        idle();
    };
    // Every wire is read for it, so once for the ops of an edit.
    const alone = settledOps(session, listen);
    const offs = [
        useCoreTransport.subscribe((view, before) => {
            // Somebody began it.
            if (before.idles && !view.idles) untouched = false;
            if (view.asked !== before.asked || view.status !== before.status) idle();
        }),
        // A song that begins on a clock nobody started stands, until they play it.
        useArrangementStore.subscribe(({ arrangement }, before) => {
            if (arrangement && !before.arrangement && useCoreTransport.getState().idles) void rollCoreTransport(session, false);
        }),
        session.on('loaded', () => {
            untouched = true;
            listen();
            const node = firstTransport(session.patch);
            useCoreTransport.setState({ node, asked: null, ...(node === useCoreTransport.getState().node ? {} : { status: null }) });
            if (node) void read(node);
        }),
        session.on('op', (op, _line, echoOfEdit) => {
            if (op.op === 'node' || op.op === 'del' || op.op === 'kind') choose();
            if (op.op === 'wire' || op.op === 'unwire' || op.op === 'del' || op.op === 'kind') alone.op(echoOfEdit);
        }),
        alone.stop,
        session.on('kinds', listen),
        session.on('transport', (node, rest) => {
            const view = useCoreTransport.getState();
            if (node !== view.node) return;
            const status = parseTransportLine(rest);
            if (!status) return;
            heard += 1;
            // Said before the engine took the last request, it is older than
            // that request: it keeps what was asked unless it agrees.
            const older = answeredFor !== askedFor && view.asked !== null && isRolling(status.state) !== view.asked;
            useCoreTransport.setState(older ? { status } : { status, asked: null });
        }),
    ];
    if (session.status === 'live') {
        choose();
        listen();
    }
    return () => {
        alive = false;
        for (const off of offs) off();
        useCoreTransport.setState(EMPTY);
    };
}

/**
 * The transport's one gesture: the play button, and Space wherever the hands
 * are. With a song, or something played for one, it plays from where the
 * playhead was put, or stops and goes back there. In a patch with a transport
 * and something to play by hand it begins a song on that transport while it stands, so that
 * the playhead moves and what is played over it lands in time; with nothing
 * to play it plays the transport, or pauses it where it is. With neither, a
 * patch that sounds by itself is held or given back, and an empty timeline
 * starts to roll. The first play of an engine started muted gives the card
 * the patch too.
 */
export function toggleCoreTransport(session: CoreSession | null): void {
    const opening = songOpening();
    if (opening) return void opening.then((there) => there && toggleCoreTransport(session));
    const view = useCoreTransport.getState();
    const song = useArrangementStore.getState();
    const muted = useCoreLive.getState().audio?.muted;
    // What rolls with no song yet, as when a Player began it, is stopped and begins none.
    const begins = () => !isPlayed(view, song.arrangement) && (showsInk() || (view.node ? openLanes().length > 0 : !view.alone && muted === false));
    if (songTransportDriven() && (song.arrangement || begins())) {
        if (song.isPlaying && !transportAwaitingEngine(song)) {
            song.stop();
            return;
        }
        if (muted) toggleCoreSound(session);
        useEditingContextStore.setState({ followPlayhead: true });
        if (transportAwaitingEngine(song)) song.retryTransport();
        else playSong();
        return;
    }
    if (!session || !view.node) {
        toggleCoreSound(session);
        return;
    }
    const play = !isPlayed(view, song.arrangement);
    // It rolled unheard: it begins now.
    if (play && view.idles) {
        useCoreTransport.setState({ idles: false });
        void session.transport('seek 1:1', view.node);
    }
    void rollCoreTransport(session, play);
}

/**
 * Play, or pause where it is: the state that is asked for, whatever it is
 * now, so asking twice changes nothing. Without a transport it is the sound
 * that is given back or held. Resolves to the engine's answer.
 */
export async function rollCoreTransport(session: CoreSession, play: boolean): Promise<CoreAnswer> {
    const view = useCoreTransport.getState();
    const node = view.node;
    if (!node) return holdCoreSound(session, !play);
    const sound = play && useCoreLive.getState().audio?.muted ? holdCoreSound(session, false) : null;
    if (transportRolling(view) !== play) {
        const request = ++askedFor;
        useCoreTransport.setState({ asked: play });
        const answer = await session.transport(play ? 'play' : 'pause', node);
        if (request === askedFor) {
            answeredFor = request;
            if (!answer.ok && useCoreTransport.getState().node === node) useCoreTransport.setState({ asked: null });
        }
        if (!answer.ok) return answer;
    }
    return (await sound) ?? { ok: true, lines: [], reasons: [] };
}

/** Go to a typed `bar.beat`, in the meters the engine's transport has. A beat its bar does not have is refused there. */
export function seekCoreTransport(session: CoreSession | null, text: string): void {
    const node = useCoreTransport.getState().node;
    const place = seekPlace(text);
    if (session && node && place) void session.transport(`seek ${place}`, node);
}

/**
 * Set the transport's tempo: an op on its `bpm`, through the binding's edit
 * path, so it is one step of undo and every other client hears it.
 */
export function setCoreTempo(binding: CoreGraphBinding | null, bpm: number): Promise<boolean> {
    const node = useCoreTransport.getState().node;
    if (!binding || !node || !Number.isFinite(bpm)) return Promise.resolve(false);
    // A machine leads: its tempo is set on it, and this one would only change unheard.
    if (leader(useCoreClock.getState().machines)) return Promise.resolve(false);
    const { arrangement, setTempo } = useArrangementStore.getState();
    // The patch has it already, and those it plays in time with do not. A song that changes its tempo keeps its own, and they are asked.
    if (useCoreLink.getState().others > 0 && (arrangement?.tempos || Number(binding.session.patch.nodes.get(node)?.sets.get('bpm') ?? 120) === bpm)) {
        return binding.session.transport(`tempo ${formatNumber(bpm)}`, node).then((answer) => answer.ok);
    }
    if (arrangement?.tempos) {
        setTempo(bpm);
        return Promise.resolve(true);
    }
    return binding.setInput(node, 'bpm', formatNumber(bpm), 'Set tempo');
}

/** Whether the patch goes on with no hand on it: then there is something to hold. */
export function usePatchAlone(): boolean {
    return useCoreTransport((state) => state.alone);
}

/** What the top pill shows and does for the patch's transport. */
export interface PillTransport {
    /** The transport's node. */
    node: string;
    /** Rolling, as asked or as the engine said. */
    rolling: boolean;
    tempo: TransportTempo & { min: number; max: number };
    /** None while it runs unheard ({@link isPlayed}): the playhead says where they are. */
    position?: { display: string; pending: boolean; onSeek: (text: string) => void };
}

/**
 * The top pill's hold on the patch's transport, or `null` when the patch has
 * none. While it rolls, its bar and beat (watched outputs the engine says at
 * most 30 times a second) are written straight onto `readout`, so a rolling
 * clock costs no render. It lives here, in the core's lazy chunk, and reaches
 * the always-loaded pill through `coreParts()`.
 */
export function usePillTransport(readout: RefObject<HTMLElement | null>): PillTransport | null {
    const node = useCoreTransport((state) => state.node);
    const status = useCoreTransport((state) => state.status);
    const song = useArrangementStore((state) => state.arrangement !== null);
    const rolling = useCoreTransport((state) => isPlayed(state, song));
    /** Where it is means nothing to them: the playhead says where they are. */
    const unheard = useCoreTransport((state) => Boolean(state.idles)) && !song;
    const asked = useCoreTransport((state) => state.asked);
    const binding = useCoreRuntime((state) => state.binding);
    const hub = useCoreRuntime((state) => state.hub);
    const range = useCoreRuntime((state) => state.binding?.session.kinds.get(TRANSPORT_KIND)?.in.find((port) => port.name === 'bpm'));

    useEffect(() => {
        if (!node || !hub || unheard) return undefined;
        const bar = `${node}.bar_number`;
        const beat = `${node}.beat_number`;
        const write = () => {
            const b = Number(hub.get(bar));
            const n = Number(hub.get(beat));
            if (!readout.current || !Number.isFinite(b) || !Number.isFinite(n) || b <= 0) return;
            const text = barBeat(b, n);
            writeText(readout.current, text);
            readout.current.setAttribute('aria-label', `Playhead at ${text}`);
        };
        const offs = [hub.subscribe(bar, write), hub.subscribe(beat, write)];
        return () => offs.forEach((off) => off());
    }, [node, hub, readout, unheard]);

    const session = binding?.session ?? null;
    // The transport's tempo at the playhead: its watched `bpm` output, which
    // follows a glide block by block where status lines are said only as it
    // starts; the status's before the engine has said the output.
    const watched = Number(useCoreValue(node ? `${node}.bpm` : null) ?? Number.NaN);
    const bpm = Number.isFinite(watched) && watched > 0 ? watched : status?.bpm;
    const { can, on, others } = useCoreLink();
    const machines = useCoreClock((state) => state.machines);
    const inTime = useMemo((): TransportInTime[] => {
        if (!session) return [];
        const link = can ? [{ name: 'Ableton Link', words: HINTS.transportLink, on, others, onToggle: (): void => void setCoreLink(session, !on) }] : [];
        return [...link, ...machines.flatMap((machine) => {
            const name = machineName(machine);
            if (!name) return [];
            const { port, leads, follows, waits } = machine;
            const way = leads === 'on' || (leads === 'off' && follows !== 'on') ? 'from' as const : 'to' as const;
            return [{
                name,
                words: way === 'from' ? HINTS.transportLeads : HINTS.transportFollows,
                on: leads === 'on' || follows === 'on',
                way,
                waits,
                onToggle: (): void => void setCoreClock(session, port, nextWay(machine)),
            }];
        })];
    }, [can, on, others, session, machines]);
    const led = leader(machines) !== undefined;
    const tempo = useMemo(() => ({
        value: bpm ?? 120,
        inTime,
        led,
        min: range?.min ?? 10,
        max: range?.max ?? 999,
        onCommit: (next: number): void => {
            void setCoreTempo(binding, Math.round(next * 100) / 100);
        },
    }), [bpm, range, binding, inTime, led]);
    const bar = status?.bar;
    const beat = status?.beat;
    const waiting = status?.state === 'waiting';
    const position = useMemo(() => ({
        display: barBeat(bar ?? 1, beat ?? 1),
        pending: asked !== null || waiting,
        onSeek: (text: string) => seekCoreTransport(session, text),
    }), [bar, beat, asked, waiting, session]);
    return node ? { node, rolling, tempo, position: unheard ? undefined : position } : null;
}
