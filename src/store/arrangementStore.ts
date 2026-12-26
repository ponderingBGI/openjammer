// src/store/arrangementStore.ts — the runtime single source of truth for the ONE
// song timeline. A human GUI drag, the assistant, and a headless agent all
// drive THIS store through the same reversible `Verb`s (src/song/verbs.ts), and one
// command-log gives them one Ctrl+Z. The store never plays the song itself — the
// song's transport driver does (the core) — it holds the authoring document,
// selection, and transport.
//
// Invariant: `arrangement` is ALWAYS normalized (every track/clip/note/lane/section
// has a stable id), so selection and the command-log can name any entity. Transport
// mirrors EngineFrame::Transport. User intent is optimistic for controls, while the
// visible playhead waits for the engine's confirming sample position.

import { create } from 'zustand';
import { isRollingMotion, type TransportFrame } from '../song/transportFrame';
import { normalizeArrangement } from '../song/normalize';
import { goneTo } from '../song/shiftTime';
import { buildTempoMap, sampleToTick, tempoAt, tickToSample } from '../song/tempoMap';
import { applyVerbs, type Verb } from '../song/verbs';
import { unboundTracks } from '../song/trackBinding';
import type { Arrangement, ArrangementClip, AudioSource } from '../song/types';
import type { TakenNote } from '../song/takenNotes';
import type { TempoMap } from '../core/wire';
import { isKeptFree } from '../core/keptFree';
import { framesPerTick, playedTo } from '../song/loopTempo';
import { logger } from '../utils/log';
import { isApplyingHistory, registerHistoryDriver, useHistoryStore, type EditVerb, type TransportSnapshot } from './historyStore';

const log = logger('song');

/** Which transport command a pending/timed-out acknowledgement belongs to. */
type TransportCommandKind = 'play' | 'record' | 'stop' | 'seek';

const visualNow = (): number => globalThis.performance?.now() ?? Date.now();

/** Runs out when the engine does not answer a transport command. */
let pendingTransportTimer: ReturnType<typeof setTimeout> | null = null;
let transportGeneration = 0;
/**
 * The sample the Play we most recently sent asked to start from, or -1 when no
 * Play is outstanding.
 *
 * The engine publishes what the transport IS, not what it has been told, so a
 * frame describing the instant BEFORE it drained our Play command carries
 * `motion: 0`. Landing after the play was acknowledged, that frame used to latch
 * `isPlaying` false — and the next guard (`!pending && !isPlaying`) then swallowed
 * every frame after it, so the playhead froze and the pill flickered back to Play
 * over a rolling transport. The engine no longer emits such a frame (it publishes
 * only on change), but "the producer happens not to do it" is not an invariant.
 *
 * A `motion: 0` frame at or before this sample PREDATES the command and describes
 * a world we have already left; only one after it may stop us.
 *
 * It covers the send -> first-ack window and NOTHING else: the first frame that
 * gets past the guards disarms it (`receiveTransportFrame`). Left armed for the
 * whole of playback it would drop every later `motion: 0` at that sample too, so
 * an engine that genuinely stopped at bar 1 could never say so and the pill would
 * show Stop over a dead transport — the worst lie it can tell.
 */
let playCommandSample = -1;
/** The loop began again since the song came to it: right before its start was its end. */
let cameRound = false;
let documentGeneration = 0;
const GESTURE_WATCHDOG_MS = 5_000;
const activePointers = new Set<number>();
function verbValueEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => verbValueEqual(value, b[index]));
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        const aRecord = a as Record<string, unknown>;
        const bRecord = b as Record<string, unknown>;
        const keys = Object.keys(aRecord);
        return keys.length === Object.keys(bRecord).length && keys.every((key) => verbValueEqual(aRecord[key], bRecord[key]));
    }
    return false;
}
if (typeof window !== 'undefined') {
    window.addEventListener('pointerdown', (event) => activePointers.add(event.pointerId), true);
    const releasePointer = (event: PointerEvent) => activePointers.delete(event.pointerId);
    window.addEventListener('pointerup', releasePointer, true);
    window.addEventListener('pointercancel', releasePointer, true);
}

function clearPendingTransportTimer(): void {
    if (pendingTransportTimer !== null) clearTimeout(pendingTransportTimer);
    pendingTransportTimer = null;
}

/**
 * What to SAY when a transport command goes unanswered.
 *
 * The engine answers in the blocks of sound it makes, and a sound card that
 * takes none (it starts slowly, or fell out) holds the answer up: what was asked
 * then happens when the card goes on, so that is what is said. The cause a
 * first-time player hits is another: a track whose `ref` names nothing cannot be voiced,
 * so there is nothing for the engine to play (FH-1 F11 — she was accused of a
 * broken engine while the fix was one chip away on her own track). When the song
 * has an unbound track we name that, and point at the gesture that fixes it. The
 * engine wording stays for the genuine case, because sometimes it IS the engine.
 */
function transportTimeoutMessage(kind: TransportCommandKind): string {
    // An unbound track explains why nothing SOUNDED. It explains nothing about a
    // seek, a stop or a loop toggle going unanswered — blaming it there is a
    // wrong accusation with a promise attached ("it will play") to a question
    // the player did not ask. Those keep the engine wording.
    if (kind === 'play' || kind === 'record') {
        const arr = useArrangementStore.getState().arrangement;
        const unbound = arr ? unboundTracks(arr) : [];
        if (unbound.length === 1) return `${unbound[0]!.name} has no instrument yet — choose one on the track and it will play.`;
        if (unbound.length > 1) return `${unbound.length} tracks have no instrument yet (starting with ${unbound[0]!.name}) — choose one on each and they will play.`;
    }
    return 'The sound has not answered yet. What you asked for happens as soon as it does. If it stays like this, look at the sound card.';
}

function armPendingTransportTimeout(generation: number, kind: TransportCommandKind): void {
    clearPendingTransportTimer();
    pendingTransportTimer = setTimeout(() => {
        pendingTransportTimer = null;
        // Settled without the engine: there is nobody left to answer.
        if (generation !== transportGeneration || useArrangementStore.getState().transportPending === null) return;
        useArrangementStore.setState({
            transportPending: null,
            pendingSeekSample: null,
            transportAwaitedCommand: kind,
            transportError: transportTimeoutMessage(kind),
        });
    }, 1500);
}

/** What play and record say before an engine plays the song. */
const NO_ENGINE = 'the engine is not connected yet.';

/**
 * Who plays the song: on the core, the served patch's transport
 * (`src/core/coreSong.ts`). The engine conducts the song there, so play, stop,
 * seek and loop become requests to its transport and its status comes back
 * through `receiveTransportFrame`. `null` (until the core binds): nothing
 * plays; the store keeps its own playhead and switches.
 */
/** A beat that a hand began, and the song goes on with. */
export interface BeatGoingOn {
    /** When the place it plays from was, on the page's clock: the song is as far behind that by now as the time since. */
    since: number;
    /** What began there meanwhile is heard at once: no hand struck it. */
    late: boolean;
}

/** What waits for a tick, by the ids of its tracks: those that come in (`true`), go out, or play something else from there on. */
export interface ComesIn { atTick: number; tracks: Record<string, boolean | 'anew'> }

export interface SongTransportDriver {
    /** The song being read for the first time: what is done to it before that is lost. Whether it was read, or `null` when it is not under way. */
    opening?: () => Promise<boolean> | null;
    /** Play from `tick`. Throws with words for the player when it cannot. */
    play: (arr: Arrangement, tick: number, beat?: BeatGoingOn) => void;
    /** Hold the playhead where it is. */
    pause: () => void;
    /** Move the playhead to `tick`, playing or not. */
    seek: (arr: Arrangement, tick: number) => void;
    /** Go to `toTick` once the playhead gets to `atTick`; `null` calls it off. Absent: it goes there at once. */
    goOn?: (arr: Arrangement, toTick: number | null, atTick: number) => void;
    /** Do this to the song on a tick, beside what waits already, or call off all that waits. Why not, if not. Absent: it is done at once. */
    later?: (arr: Arrangement, atTick: number, verbs: readonly Verb[] | null) => Promise<string[]>;
    /** The song as it will be from a tick on, with what waits for it and for those before it. */
    songAt?: (atTick: number) => Arrangement;
    /** The song's loop was switched on or off (`loopEnabled`). */
    loop: () => void;
    /** Be in the loop, as far into a round as it is now (`comeRound`). Absent: it plays on. */
    comeRound?: (late: boolean) => void;
    /** The tempo and meter it is at. Absent, or `null`: it has none of its own. */
    clock?: () => Pick<Arrangement, 'tempoBpm' | 'timeSignature'> | null;
    /** Why a feature is not on this transport yet, for the player to read. */
    lacks: (feature: 'record' | 'punch' | 'click' | 'count-in') => string;
    /**
     * Arm a track for recording, or disarm it. Returns why it cannot be,
     * in words for the player, or `null`. Absent: this transport records nothing.
     */
    arm?: (arr: Arrangement, trackId: string, on: boolean, as?: 'midi' | 'audio') => string | null;
    /** Open the microphones that lead to these tracks, before they record: why one stays shut, in words for the player. `null` where there is nothing to wait for. */
    listen?: (trackIds: readonly string[]) => Promise<string | null> | null;
    /**
     * Record the armed tracks from `tick`, inside `punch` (ticks) when one is
     * given: recording starts, then play. Throws with words for the player.
     */
    record?: (arr: Arrangement, tick: number, punch?: { startTick: number; endTick: number }) => void;
    /** Stop recording and the transport. What was recorded goes into the song on its own. */
    stopRecording?: () => void;
    /** Turn the click on or off. Absent: this transport has none. */
    click?: (on: boolean) => void;
    /** Count in this many bars before playing. Absent: this transport does not. */
    countIn?: (bars: 0 | 1 | 2) => void;
    /**
     * Make a sound dropped on a track (a library row's `blob:` constant, or
     * a file) a source the song plays: the source, or why it cannot be, in
     * words for the player. Absent: sounds cannot be dropped in.
     */
    bringSound?: (what: SoundDrop) => Promise<AudioSource | string>;
    /** The beats a minute of a sound that is a loop, 0 for any other. */
    soundBpm?: (source: AudioSource) => Promise<number>;
    /** Whether something beside the song keeps its beat for who plays: the click, or a node that goes with the transport. */
    beatHeard?: () => boolean;
    /**
     * Sound a key on the instrument a track plays, or let it go: the piano
     * roll's audition of a drawn or clicked note. Not recorded, not an edit.
     * `velocity` is 0 to 127. Absent: nothing auditions.
     */
    audition?: (trackId: string, pitch: number, velocity: number, on: boolean) => void;
}

let songTransport: SongTransportDriver | null = null;

/** Give the song to a transport (the core's), or take it away with `null`. */
export function setSongTransportDriver(driver: SongTransportDriver | null): void {
    songTransport = driver;
}

/** Whether a transport plays the song (on the core). */
export function songTransportDriven(): boolean {
    return songTransport !== null;
}

/** The song that is being opened, to wait for: whether it came. */
export const songOpening = (): Promise<boolean> | null => songTransport?.opening?.() ?? null;

/** The tempo and meter of the patch's own clock, when it has one: a song that begins there keeps them. */
export function songClock(): Pick<Arrangement, 'tempoBpm' | 'timeSignature'> | undefined {
    return songTransport?.clock?.() ?? undefined;
}

/** The tempo where the song is now, or the patch's while there is no song. */
export function tempoNow(): number | undefined {
    const { arrangement, currentTick } = useArrangementStore.getState();
    if (!arrangement?.tempos) return arrangement?.tempoBpm ?? songClock()?.tempoBpm;
    return tempoAt(arrangement, currentTick());
}

/** The song's transport's own audition of a key on a track, when it has one (on the core). */
export function songTransportAudition(): SongTransportDriver['audition'] {
    return songTransport?.audition;
}

/** Whether a sound can be dropped on a track: the song's transport takes one. */
export function songTakesSounds(): boolean {
    return Boolean(songTransport?.bringSound);
}

/** Which song is open: another number once another one is. What was read for the one before is not put in this one. */
export const songOpened = (): number => documentGeneration;

/** Resolves once no gesture holds the timeline, so an edit applies at once instead of queueing behind it. */
export async function gestureOver(): Promise<void> {
    while (useArrangementStore.getState().isGestureOpen()) await new Promise((resolve) => setTimeout(resolve, 50));
}

/**
 * A sound of the library, or a part of one `from` a second on and `ticks` long, which follows the song from its own
 * `bpm`, goes round as a clip does and fades in and out over so many ticks, at equal power; or a file, which may begin with a `lead`
 * of that many frames that is not heard until its edge is pulled out, and was played to a song of that `bpm`.
 */
export type SoundDrop = { blob: string; name?: string; from?: number; ticks?: number; gain?: number; bpm?: number; round?: number; into?: number; fades?: readonly [into: number, out: number] } | { file: File; name?: string; lead?: number; layer?: number; bpm?: number };

/** What a sound let go on the timeline is called before it is in the song. */
export const soundName = (sound: SoundDrop): string => (sound.name ?? ('file' in sound ? sound.file.name : 'the sound'));

const NO_SOUNDS = 'Sounds are dropped into the song on the core.';

/** Make a sound a source the song can play, or say why it cannot be. */
export async function bringSound(sound: SoundDrop): Promise<AudioSource | string> {
    try {
        return (await songTransport?.bringSound?.(sound)) ?? NO_SOUNDS;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

/** The tempo of a sound that is a loop, 0 for any other or when nothing here can say. */
export async function loopTempo(source: AudioSource): Promise<number> {
    return (await songTransport?.soundBpm?.(source).catch(() => 0)) ?? 0;
}

/** The tempo what was played from `from` to `to` for the track `on` was played to, 0 where nothing kept time. */
export function tempoPlayedTo(from: number, to: number, on?: string): number {
    const { arrangement } = useArrangementStore.getState();
    return arrangement ? playedTo(arrangement, from, to, songTransport?.beatHeard?.() ?? false, on) : 0;
}

/** A loop's length in ticks: its last beat ends where the next begins, whatever rings on. */
function wholeBeats(ticks: number, ppq = 960): number {
    const whole = Math.round(ticks / ppq) * ppq;
    return Math.abs(ticks - whole) < ppq * 0.15 ? whole : Math.round(ticks);
}

/** How many ticks a sound lasts from `startTick` on at its own speed. */
function playedTicks(map: TempoMap, startTick: number, source: AudioSource, lead: number): number {
    const seconds = (source.frames - lead) / Math.max(1, source.sampleRate);
    return sampleToTick(map, tickToSample(map, startTick) + seconds * map.sample_rate) - startTick;
}

/** Where sounds go: one after the other on a track of the song, or, by their names, each on a track of its own that `verbs` make. */
export type SoundPlace = string | ((names: string[]) => { trackIds: string[]; verbs: Verb[] });

/** Fades of so many ticks as a clip of this length has them: the two never meet. */
function fadesOf([into, out]: readonly [into: number, out: number], long: number): Pick<ArrangementClip, 'fadeIn' | 'fadeOut'> {
    const lengthTick = Math.max(0, Math.min(Math.round(into), long));
    const left = Math.min(Math.round(out), long - lengthTick);
    return { ...(lengthTick > 0 ? { fadeIn: { lengthTick, shape: 'constantPower' } } : {}), ...(left > 0 ? { fadeOut: { lengthTick: left, shape: 'constantPower' } } : {}) };
}

/**
 * Bring sounds into the song at `tick`. Each becomes a source of the song
 * (unless the song has those bytes already) and a clip of it, as long as the
 * sound, at the tempo there: all of them one step of undo. Resolves to the
 * clips made and, in words for the player, why some could not be. Neither,
 * when another song was opened meanwhile or the edit was refused and the
 * store says why.
 */
export async function dropSounds(on: SoundPlace, tick: number, sounds: readonly SoundDrop[]): Promise<{ clipIds: string[]; problems: string[] }> {
    const driver = songTransport;
    const generation = documentGeneration;
    if (!songTakesSounds()) return { clipIds: [], problems: [NO_SOUNDS] };
    const sources: AudioSource[] = [];
    /** How much of each stays unheard at its start, on which layer it goes, how long at most and how loud. */
    const cuts: Array<{ lead: number; layer: number; ticks?: number; gain?: number; bpm?: number; round?: number; into?: number; fades?: readonly [into: number, out: number]; played?: boolean }> = [];
    const problems: string[] = [];
    for (const sound of sounds) {
        const source = await bringSound(sound);
        if (typeof source === 'string') problems.push(`${soundName(sound)} could not go into the song: ${source}`);
        else {
            // What was sung or played here is no loop, whatever is heard in it; a loop goes with the song, and they as they are told.
            const bpm = 'lead' in sound || 'from' in sound ? ('bpm' in sound && sound.bpm) || 0 : await loopTempo(source);
            sources.push(bpm ? { ...source, naturalBpm: bpm } : source);
            cuts.push({ lead: 'from' in sound ? Math.round((sound.from ?? 0) * source.sampleRate) : 0, layer: 0, ...sound, played: 'lead' in sound });
        }
    }
    if (!sources.length) return { clipIds: [], problems };
    // A drag held meanwhile: the clips go in once it is let go, against the song as it is then.
    await gestureOver();
    // Brought in for a song that is no longer open: they are not put in the one that is.
    if (driver !== songTransport || generation !== documentGeneration) return { clipIds: [], problems: [] };
    const { trackIds, verbs } = typeof on === 'string' ? { trackIds: sources.map(() => on), verbs: [] } : on(sources.map((source) => source.name));
    const store = useArrangementStore.getState();
    const arr = store.arrangement;
    if (!arr || (typeof on === 'string' && !arr.tracks.some((item) => (item.id ?? item.ref) === on))) return { clipIds: [], problems: [...problems, 'That track is gone.'] };
    // A song with nothing in it yet goes as its first loop does.
    const first = arr.tracks.some((track) => track.clips.length) ? undefined : sources.find((source, at) => source.naturalBpm && !cuts[at]!.played)?.naturalBpm;
    if (first) verbs.push({ kind: 'setTempo', tempoBpm: first });
    const map = buildTempoMap(first ? { ...arr, tempoBpm: first } : arr);
    const known = new Set(Object.keys(arr.sources ?? {}));
    let startTick = Math.max(0, Math.round(tick));
    const clipIds = sources.map((brought, at) => {
        const { lead, layer, ticks = Infinity, gain = 1, bpm: told, round, into, fades = [0, 0] } = cuts[at]!;
        const here = arr.sources?.[brought.id];
        let source = here?.kind === 'audio' ? here : brought;
        // It lay here at its own speed, which is the song's: from now on it follows.
        if (here && told && !source.naturalBpm) {
            source = { ...source, naturalBpm: told };
            verbs.push({ kind: 'setSourceBpm', sourceId: source.id, bpm: told });
        }
        const own = (source.frames - lead) / framesPerTick(source, arr);
        const whole = source.naturalBpm ? (told ? own : wholeBeats(own, arr.ppq)) : playedTicks(map, startTick, source, lead);
        const lengthTick = Math.max(1, Math.round(round ? ticks : Math.min(ticks, whole)));
        const id = store.mintId('clip');
        if (!known.has(source.id)) verbs.push({ kind: 'addSource', source });
        known.add(source.id);
        verbs.push({ kind: 'addClip', trackId: trackIds[at]!, clip: { id, sourceId: source.id, startTick, lengthTick, ...(lead ? { sourceStart: lead } : {}), ...(round ? { round: Math.round(round) } : {}), ...(into ? { into: Math.round(into) } : {}), ...(layer ? { layerIndex: layer } : {}), ...(gain === 1 ? {} : { gain }), ...fadesOf(fades, lengthTick) } });
        if (typeof on === 'string') startTick += lengthTick;
        return id;
    });
    useHistoryStore.getState().begin(sources.length === 1 ? `Bring in ${sources[0]!.name}` : `Bring in ${sources.length} sounds`, 'arrangement');
    try {
        store.apply(verbs);
    } finally {
        useHistoryStore.getState().commit();
    }
    const there = new Set(useArrangementStore.getState().arrangement?.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
    return { clipIds: clipIds.filter((id) => there.has(id)), problems };
}

/** Play `arr` from `playheadTick` on the song's transport, until it is stopped. Throws when nothing plays the song. */
function startPreview(arr: Arrangement, playheadTick: number, beat?: BeatGoingOn): void {
    if (!songTransport) throw new Error(NO_ENGINE);
    songTransport.play(arr, playheadTick, ...(beat ? [beat] : []));
}

/** Stop the song's transport. Never throws. */
function stopPreview(): void {
    try {
        songTransport?.pause();
    } catch {
        // Already stopped — the transport state is authoritative.
    }
}

/** Where the ids minted for `arr` go on: past its own counter, and past the ids it holds (a new song's `track-1`). */
function seedCounter(arr: Arrangement): number {
    return Math.max(arr.idCounter ?? 0, counterPast(arr));
}

/** One past the largest `-<n>` an id of `arr` ends in. */
function counterPast(arr: Arrangement): number {
    let max = 0;
    const scan = (id: string | undefined) => {
        if (!id) return;
        const m = /-(\d+)$/.exec(id);
        if (m) max = Math.max(max, Number(m[1]));
    };
    for (const t of arr.tracks) {
        scan(t.id);
        for (const c of t.clips) {
            scan(c.id);
        }
        for (const l of t.automation ?? []) scan(l.id);
    }
    for (const source of Object.values(arr.sources ?? {})) {
        scan(source.id);
        if (source.kind === 'midi') for (const note of source.notes) scan(note.id);
    }
    for (const location of arr.locations ?? []) scan(location.id);
    return max + 1;
}

interface QueuedEditResult {
    id: number;
    status: 'queued' | 'applied' | 'rejected';
    summary: string;
}

interface ArrangementApplyResult {
    status: 'applied' | 'queued';
    queuedEdit?: QueuedEditResult;
    requestUndo?: () => void;
}

interface ArrangementStore {
    /** The current song (always normalized), or null when no song is open. */
    arrangement: Arrangement | null;

    /** Monotonic authoring-document revision. Transport, selection, and previews do not bump it. */
    docVersion: number;

    // ── selection (UI) ──
    selectedClipId: string | null;

    // ── transport ──
    isPlaying: boolean;
    /** Latest engine-confirmed musical position. */
    playheadTick: number;
    transportSample: number;
    transportMotion: number;
    transportFrameAtMs: number | null;
    transportPending: 'play' | 'seek' | null;
    transportError: string | null;
    /**
     * WHICH command the live `transportError` belongs to.
     *
     * "An error is set and we think we are playing" is not the same question as
     * "the start we sent is unconfirmed", and conflating them made a SEEK that
     * went unacknowledged on a genuinely rolling song turn the pill into a Play
     * button that re-issued the song and could never stop it. The glyph and the
     * gesture both need to know what we are waiting for, not merely that we are.
     */
    transportAwaitedCommand: TransportCommandKind | null;
    lastQueuedEditResult: QueuedEditResult | null;
    pendingSeekSample: number | null;
    playOriginTick: number;
    /** Where the song goes next, and the tick it goes there on: another part of it, asked for while it plays. */
    comesNext: { toTick: number; atTick: number } | null;
    /** The tracks that come in or go out on a bar line to come. */
    /** What waits for its place in the song, the nearest first. */
    comesIn: readonly ComesIn[];
    loopOn: boolean;
    loopEnabled: boolean;
    armedTrackIds: string[];
    clickEnabled: boolean;
    countInBars: 0 | 1 | 2;
    punchEnabled: boolean;
    isRecording: boolean;
    recordStartTick: number | null;
    ghostNotes: readonly TakenNote[];
    recordError: string | null;

    // ── actions ──
    /**
     * Load a song (normalized on entry); resets the transport — which is also
     * why `Ctrl+Z` of a preset rig stops playback: taking the Song away is a
     * document swap, and that is intended (the song being played is gone).
     *
     * By default this also CLEARS the command-log: opening a different document
     * is not an edit to the current one, and an undo across that boundary would
     * put half of one song inside another.
     *
     * `history: 'keep'` leaves the log as it is and records nothing: the song
     * begins under what the player does (the first Play, the first phrase kept),
     * and they opened nothing.
     *
     * `history: 'record'` exists for one shape: an atomic
     * graph+arrangement operation — installing a preset rig — where the Song and
     * the patch the player just asked for are ONE gesture. It keeps the log and
     * records a `document` entry whose inverse is the arrangement that was open
     * before, so the whole rig (nodes, cables AND Song) leaves on one `Ctrl+Z`.
     * Called inside an open history gesture it merges into that single entry;
     * called OUTSIDE one it mints its own standalone `Load song` / `Close song`
     * entry (no production caller does that today — `installRig` is the only
     * one and it always brackets — but the shape is deliberate and pinned).
     *
     * `transport` is the loop arm this document should land with. Omitted, the
     * arm resets to off exactly as it always has; passed, it is applied through
     * `setLoopEnabled` (so the engine hears it too) and recorded in the
     * snapshot, which is what makes redo reproduce the do and undo restore the
     * switch the player had.
     */
    setArrangement: (arr: Arrangement | null, options?: { history?: 'keep' | 'record'; transport?: TransportSnapshot }) => void;
    /**
     * Take the song as someone else changed it (another client of the core, or
     * its file on disk), keeping the transport and the history. It is not an
     * edit here, so it records nothing; an undo after it undoes this page's
     * own last edit. Refused (false) while a gesture is open: the caller
     * offers it again once the gesture closes. `asIs`: `arr` is this store's
     * arrangement with only what tracks and lanes lead to changed (their refs,
     * the graph), so it is taken as it is: not normalized again, which copies
     * every note of every source.
     */
    adoptArrangement: (arr: Arrangement, options?: { asIs?: boolean }) => boolean;
    /** Apply one verb or an atomic batch. Preview applications are transient; the
     * next non-preview application commits one history entry and re-anchors once. */
    apply: (verb: Verb | Verb[], options?: { preview?: boolean }) => ArrangementApplyResult;
    undo: () => void;
    redo: () => void;
    canUndo: () => boolean;
    canRedo: () => boolean;
    beginGesture: (label: string) => number;
    isGestureOpen: (id?: number) => boolean;
    previewGesture: (verbs: Verb | Verb[]) => void;
    commitGesture: (id?: number) => void;
    abortGesture: () => void;
    /** Mint a fresh, collision-free entity id (e.g. `mintId('clip')` → `clip-7`). */
    mintId: (prefix: string) => string;

    selectClip: (clipId: string | null) => void;

    /** Play from where the playhead stands, or from `from`; Stop goes back to the playhead's place. */
    play: (from?: number, beat?: BeatGoingOn) => void;
    stop: () => void;
    /** Ask the engine to start again after it never answered. See {@link transportAwaitingEngine}. */
    retryTransport: () => void;
    /** Move the playhead to a tick (keeps playing if it was playing). */
    seek: (tick: number) => void;
    /** Go to `toTick` once the song gets to `atTick`; `null` calls that off. The engine says so (`comesNext`). */
    goOn: (toTick: number | null, atTick?: number) => void;
    /** Do this to the song once it gets to a tick (`comesIn`), on that very frame; `null` calls off all that waits. Why not, if not. */
    later: (atTick: number, verbs: readonly Verb[] | null) => Promise<string[]>;
    /** The song as it will be from a tick on. */
    songAt: (atTick: number) => Arrangement | null;
    returnToStart: () => void;
    setTempo: (tempoBpm: number) => void;
    setLoopEnabled: (on: boolean) => void;
    /**
     * The loop was closed while the song plays: past its end already, it goes back by whole rounds, so
     * that the beat goes on. With `late`, what began in the round meanwhile is heard at once.
     */
    comeRound: (late: boolean) => void;
    setPunchEnabled: (on: boolean) => void;
    setClick: (on: boolean) => void;
    setCountIn: (bars: 0 | 1 | 2) => void;
    /** Arm a track or disarm it; `as` asks for MIDI or sound where the track could record either. */
    armTrack: (trackId: string, on: boolean, as?: 'midi' | 'audio') => { ok: boolean; message?: string };
    record: () => Promise<void>;
    receiveTransportFrame: (frame: TransportFrame) => void;
    /** Where the song is now, or was at `at`, by the clock of `performance.now()`: from the last complete engine snapshot on. */
    currentTick: (at?: number) => number;
}

let idCounter = 1;

/** Said later than this, and still so after a while, the song did not go on as it was thought to. */
const LATE_MS = 150;
/** A page that stood still reads all that waited at once, and is up to date after this. */
const CAUGHT_UP_MS = 300;
let lateSince: number | undefined;

/**
 * When the song was where the engine says it is. This page may have been busy and read it late: the song goes on
 * evenly, so what comes later than the last word lets one expect was only read later.
 */
function frameAt({ transportMotion, transportSample, transportFrameAtMs }: Pick<ArrangementStore, 'transportMotion' | 'transportSample' | 'transportFrameAtMs'>, frame: TransportFrame, rate: number, loop: number): number {
    const now = visualNow();
    // Come round, it went as much further as the loop is long.
    const went = frame.sample - transportSample + loop;
    if (transportFrameAtMs === null || transportMotion !== 1 || frame.motion !== 1 || went <= 0) return now;
    const due = transportFrameAtMs + (went * 1000) / rate;
    if (now - due < LATE_MS) lateSince = undefined;
    else if (now - (lateSince ??= now) > CAUGHT_UP_MS) {
        lateSince = undefined;
        return now;
    }
    // A little nearer each time, for a card whose clock is slower than this one.
    return Math.min(now, due + 0.5);
}

export const useArrangementStore = create<ArrangementStore>((set, get) => {
    let previewBase: Arrangement | null = null;
    let previewVerbs: Verb[] = [];
    let gestureDepth = 0;
    let gestureId = 0;
    let gestureIds: number[] = [];
    let gestureFrames: Array<{ committed: Verb[]; preview: Verb[] }> = [];
    let gestureWatchdog: ReturnType<typeof setTimeout> | null = null;
    let queuedEditId = 0;
    let queuedApplies: Array<{ verbs: Verb[]; result: QueuedEditResult; undoRequested: boolean }> = [];

    const clearGestureWatchdog = (): void => {
        if (gestureWatchdog !== null) clearTimeout(gestureWatchdog);
        gestureWatchdog = null;
    };

    const armGestureWatchdog = (): void => {
        clearGestureWatchdog();
        gestureWatchdog = setTimeout(() => {
            gestureWatchdog = null;
            if (gestureDepth === 0) return;
            if (activePointers.size > 0) {
                armGestureWatchdog();
                return;
            }
            log.warn('timeline gesture watchdog auto-closed an ownerless gesture', { detail: `${gestureDepth} frame(s) were open for over ${GESTURE_WATCHDOG_MS}ms` });
            const framesToClose = gestureDepth;
            for (let index = 0; index < framesToClose && gestureDepth > 0; index += 1) get().commitGesture();
        }, GESTURE_WATCHDOG_MS);
    };

    const applyAtomic = (verbs: Verb[]): { ok: boolean; summary: string } => {
        const arr = get().arrangement;
        if (!arr || verbs.length === 0) return { ok: false, summary: 'Timeline edit was rejected: no song or verbs.' };
        try {
            const { next, inverse } = applyVerbs(arr, verbs);
            set({ arrangement: next, docVersion: get().docVersion + 1, transportError: null });
            useHistoryStore.getState().record(
                verbs.map((item): EditVerb => ({ domain: 'arrangement', verb: item })),
                inverse.map((item): EditVerb => ({ domain: 'arrangement', verb: item })),
                verbs.length === 1 ? verbs[0]!.kind : 'Edit timeline',
                'arrangement',
            );
            return { ok: true, summary: `Applied ${verbs.length} queued timeline edit(s).` };
        } catch (error) {
            const message = `Timeline edit was rejected: ${error instanceof Error ? error.message : String(error)}`;
            log.warn('queued timeline edit was rejected atomically', { detail: message });
            set({ transportError: message });
            return { ok: false, summary: message };
        }
    };

    const flushQueuedApplies = (): void => {
        if (gestureDepth > 0 || queuedApplies.length === 0) return;
        const queue = queuedApplies;
        queuedApplies = [];
        for (const item of queue) {
            const applied = applyAtomic(item.verbs);
            item.result.status = applied.ok ? 'applied' : 'rejected';
            item.result.summary = applied.summary;
            set({ lastQueuedEditResult: { ...item.result } });
            if (applied.ok && item.undoRequested) get().undo();
        }
    };

    /** Stopped, the playhead goes back to where playing began. The engine says so once it is there. */
    const backToOrigin = (): void => {
        const { arrangement, playOriginTick } = get();
        if (!arrangement) return;
        const generation = ++transportGeneration;
        const samples = tickToSample(buildTempoMap(arrangement), playOriginTick);
        playCommandSample = -1;
        set({
            isPlaying: false, playheadTick: playOriginTick, transportSample: samples, transportMotion: 0,
            transportPending: 'seek', pendingSeekSample: samples, transportError: null, transportAwaitedCommand: null,
        });
        songTransport?.seek(arrangement, playOriginTick);
        armPendingTransportTimeout(generation, 'stop');
    };

    const finishRecording = (): void => {
        const state = get();
        if (!state.isRecording || !state.arrangement || state.recordStartTick === null) return;
        // The engine ends the take where the transport stops and puts it in
        // the song itself; it comes back as an edit with its own undo step.
        set({ isRecording: false, recordStartTick: null, ghostNotes: [] });
        try {
            songTransport?.stopRecording?.();
        } catch (error) {
            set({ isPlaying: false, recordError: `Recording could not be stopped: ${error instanceof Error ? error.message : String(error)}`, transportPending: null });
            return;
        }
        backToOrigin();
    };

    return {
        arrangement: null,
        docVersion: 0,
        selectedClipId: null,
        isPlaying: false,
        playheadTick: 0,
        transportSample: 0,
        transportMotion: 0,
        transportFrameAtMs: null,
        transportPending: null,
        transportError: null,
        transportAwaitedCommand: null,
        lastQueuedEditResult: null,
        pendingSeekSample: null,
        playOriginTick: 0,
        comesNext: null,
        comesIn: [],
        loopOn: false,
        loopEnabled: false,
        armedTrackIds: [],
        clickEnabled: false,
        countInBars: 0,
        punchEnabled: false,
        isRecording: false,
        recordStartTick: null,
        ghostNotes: [],
        recordError: null,

        setArrangement: (arr, options) => {
            // Loading a new song stops any preview of the old one (release + restore).
            // On the core the transport belongs to the patch: a song opened while
            // nothing here plays it (the engine's own song, read on connecting)
            // leaves it as it is. So does the song read again: it plays on.
            const goesOn = options?.history === 'keep';
            if (!songTransport || (get().isPlaying && !goesOn)) stopPreview();
            const previous = get().arrangement;
            // Captured BEFORE the reset below: this is the arm the player had,
            // and the inverse of a preserved swap has to put it back.
            const previousTransport: TransportSnapshot = { loopEnabled: get().loopEnabled, loopOn: get().loopOn };
            const normalized = arr ? normalizeArrangement(arr) : null;
            previewBase = null;
            previewVerbs = [];
            gestureDepth = 0;
            gestureIds = [];
            gestureFrames = [];
            clearGestureWatchdog();
            queuedApplies = [];
            idCounter = normalized ? seedCounter(normalized) : 1;
            documentGeneration += 1;
            transportGeneration += 1;
            clearPendingTransportTimer();
            set({
                // Loading a song IS an authoring-document change: the emergency
                // crash backup keys off `getDocumentVersion()`, and without this
                // bump a freshly opened starter was never backed up at all — a
                // SIGKILL right after "Start from …" lost the whole song (N2's
                // recovery journey reproduced exactly that: crash detected, no
                // payload to restore). Transport/selection resets still don't bump.
                docVersion: get().docVersion + 1,
                arrangement: normalized,
                selectedClipId: null,
                ...(goesOn ? {} : { isPlaying: false, playheadTick: 0, transportSample: 0, transportMotion: 0, transportFrameAtMs: null, playOriginTick: 0, comesIn: [], comesNext: null }),
                transportPending: null,
                transportError: null,
                transportAwaitedCommand: null,
                lastQueuedEditResult: null,
                pendingSeekSample: null,
                loopOn: false,
                loopEnabled: false,
                armedTrackIds: [],
                punchEnabled: false,
                isRecording: false,
                recordStartTick: null,
                ghostNotes: [],
                        recordError: null,
            });
            // A new document, a new transport: the old song's play origin is not
            // a reference for anything this one's engine will say.
            playCommandSample = -1;
            // A document can arrive with its loop already armed: the rig
            // installer asks for it, and undo/redo replay carries the arm in
            // the snapshot. Routed through `setLoopEnabled` so the transport
            // hears it, not just the store. Omitted, the reset above stands.
            if (options?.transport) {
                get().setLoopEnabled(options.transport.loopEnabled);
                set({ loopOn: options.transport.loopOn });
            }
            if (!options?.history) {
                // The law: opening a document resets the command-log.
                useHistoryStore.getState().clear();
                return;
            }
            if (options.history === 'keep') return;
            // Part of a larger gesture. Keep the log, and put the swap IN it so
            // it can be taken back — unless we ARE the undo/redo replaying it,
            // in which case recording would append the step we just reversed.
            if (isApplyingHistory()) return;
            const appliedTransport: TransportSnapshot = { loopEnabled: get().loopEnabled, loopOn: get().loopOn };
            useHistoryStore.getState().record(
                [{ domain: 'document', verb: { kind: 'setArrangement', arrangement: normalized, transport: appliedTransport } }],
                [{ domain: 'document', verb: { kind: 'setArrangement', arrangement: previous, transport: previousTransport } }],
                normalized ? 'Load song' : 'Close song',
                'arrangement',
            );
        },

        apply: (verb, options) => {
            const current = get().arrangement;
            const isPreview = options?.preview === true;
            const arr = previewBase ?? current;
            if (!arr) return { status: 'applied' };
            const verbs = Array.isArray(verb) ? verb : [verb];
            if (verbs.length === 0) return { status: 'applied' };
            if (previewBase && useHistoryStore.getState().open && !isPreview) {
                const result: QueuedEditResult = { id: ++queuedEditId, status: 'queued', summary: 'Queued behind a live performer gesture.' };
                const queued = { verbs: structuredClone(verbs), result, undoRequested: false };
                queuedApplies.push(queued);
                set({ lastQueuedEditResult: { ...result } });
                return {
                    status: 'queued',
                    queuedEdit: result,
                    requestUndo: () => {
                        if (result.status === 'applied') get().undo();
                        else if (result.status === 'queued') queued.undoRequested = true;
                    },
                };
            }
            const { next, inverse } = applyVerbs(arr, verbs);
            if (isPreview) {
                previewBase ??= arr;
                previewVerbs = verbs;
                set({ arrangement: next });
                return { status: 'applied' };
            }
            previewBase = null;
            set({
                arrangement: next,
                docVersion: get().docVersion + 1,
            });
            useHistoryStore.getState().record(
                verbs.map((item): EditVerb => ({ domain: 'arrangement', verb: item })),
                inverse.map((item): EditVerb => ({ domain: 'arrangement', verb: item })),
                verbs.length === 1 ? verbs[0]!.kind : 'Edit timeline',
                'arrangement',
            );
            return { status: 'applied' };
        },

        adoptArrangement: (arr, options) => {
            if (gestureDepth > 0 || previewBase) return false;
            const normalized = options?.asIs ? arr : normalizeArrangement(arr);
            // Ids another client minted are past the counter here too: a
            // song from the engine carries no counter of its own.
            if (!options?.asIs) idCounter = Math.max(idCounter, seedCounter(normalized));
            // Where the playhead is, read on the tempo map it was heard on.
            const playing = get().isPlaying;
            const tick = playing ? get().currentTick() : 0;
            set({ arrangement: normalized, docVersion: get().docVersion + 1 });
            if (playing) {
                // The same tick on the new map, from now.
                if (get().transportFrameAtMs !== null) set({ transportSample: tickToSample(buildTempoMap(normalized), tick), transportFrameAtMs: visualNow() });
            }
            return true;
        },
        undo: () => useHistoryStore.getState().undo(),
        redo: () => useHistoryStore.getState().redo(),
        canUndo: () => useHistoryStore.getState().canUndo(),
        canRedo: () => useHistoryStore.getState().canRedo(),
        beginGesture: (label) => {
            if (!previewBase) {
                previewBase = get().arrangement;
                previewVerbs = [];
            }
            gestureDepth += 1;
            gestureId += 1;
            gestureIds.push(gestureId);
            gestureFrames.push({ committed: [], preview: [] });
            useHistoryStore.getState().begin(label, 'arrangement');
            armGestureWatchdog();
            return gestureId;
        },
        isGestureOpen: (id) => previewBase !== null && (id === undefined || gestureIds.at(-1) === id),
        previewGesture: (verb) => {
            if (!previewBase) return;
            armGestureWatchdog();
            const verbs = Array.isArray(verb) ? verb : [verb];
            const frame = gestureFrames.at(-1);
            if (frame) frame.preview = verbs;
            previewVerbs = gestureFrames.length
                ? gestureFrames.flatMap((item) => [...item.committed, ...item.preview])
                : verbs;
            const { next } = applyVerbs(previewBase, verbs);
            set({ arrangement: next });
        },
        commitGesture: (id) => {
            if (!previewBase) return;
            if (id !== undefined && gestureIds.at(-1) !== id) return;
            if (gestureDepth > 1) {
                gestureDepth -= 1;
                gestureIds.pop();
                const inner = gestureFrames.pop();
                const parent = gestureFrames.at(-1);
                if (inner && parent) parent.committed.push(...inner.committed, ...inner.preview);
                useHistoryStore.getState().commit();
                armGestureWatchdog();
                return;
            }
            const base = previewBase;
            const verbs = previewVerbs;
            previewBase = null;
            previewVerbs = [];
            gestureDepth = 0;
            gestureIds = [];
            gestureFrames = [];
            clearGestureWatchdog();
            if (!verbs.length) {
                set({ arrangement: base });
                useHistoryStore.getState().commit();
                flushQueuedApplies();
                return;
            }
            const { next, inverse } = applyVerbs(base, verbs);
            // Returning a gesture to its exact origin is not an edit. Keep the
            // document version and unified history cursor unchanged.
            if (verbs.length === inverse.length && verbs.every((verb, index) => verbValueEqual(verb, inverse[inverse.length - 1 - index]!))) {
                set({ arrangement: base });
                useHistoryStore.getState().commit();
                flushQueuedApplies();
                return;
            }
            set({ arrangement: next, docVersion: get().docVersion + 1 });
            useHistoryStore.getState().record(
                verbs.map((item): EditVerb => ({ domain: 'arrangement', verb: item })),
                inverse.map((item): EditVerb => ({ domain: 'arrangement', verb: item })),
                undefined,
                'arrangement',
            );
            useHistoryStore.getState().commit();
            flushQueuedApplies();
        },
        abortGesture: () => {
            const base = previewBase;
            previewBase = null;
            previewVerbs = [];
            gestureDepth = 0;
            gestureIds = [];
            gestureFrames = [];
            // Put back once the gesture is closed, so that whoever waited for
            // it to close (a song from the engine, on the core) hears it.
            if (base) set({ arrangement: base });
            clearGestureWatchdog();
            useHistoryStore.getState().abort();
            flushQueuedApplies();
        },

        mintId: (prefix) => {
            while (isKeptFree(`${prefix}-${idCounter}`)) idCounter++;
            const id = `${prefix}-${idCounter++}`;
            const arrangement = get().arrangement;
            if (previewBase) previewBase = { ...previewBase, idCounter };
            if (arrangement) set({ arrangement: { ...arrangement, idCounter } });
            return id;
        },

        selectClip: (clipId) => set({ selectedClipId: clipId }),

        play: (from, beat) => {
            if (get().isPlaying) return;
            const arr = get().arrangement;
            if (!arr) return;
            const state = get();
            const placed = state.transportPending === 'seek' && state.pendingSeekSample !== null
                ? sampleToTick(buildTempoMap(arr), state.pendingSeekSample)
                : state.playheadTick;
            const origin = from ?? placed;
            try {
                playCommandSample = tickToSample(buildTempoMap(arr), origin);
                startPreview(arr, origin, beat);
                const generation = ++transportGeneration;
                set({ isPlaying: true, playOriginTick: placed, transportPending: 'play', transportError: null, transportAwaitedCommand: null });
                armPendingTransportTimeout(generation, 'play');
            } catch (error) {
                stopPreview();
                playCommandSample = -1;
                const message = `Playback could not start: ${error instanceof Error ? error.message : String(error)}`;
                log.error('playback could not start', { detail: message });
                set({ isPlaying: false, transportPending: null, transportError: message });
            }
        },

        /*
         * The one thing a button showing PLAY is allowed to do while the engine
         * is silent: ask again. `play()` early-returns on `isPlaying`, so the
         * optimistic flag is cleared first — this is a fresh attempt at the same
         * intent, not a stop dressed up as one.
         */
        retryTransport: () => {
            // Belt and braces beside `transportAwaitingEngine`'s own exclusion:
            // re-entering `play()` here would re-issue the preview WITHOUT the
            // record flag while `isRecording` and the MIDI
            // journal still pointed at the dead session — a phantom take with no
            // way out. A recording is ended by Stop, never retried behind the
            // performer's back.
            if (get().isRecording) return;
            if (!transportAwaitingEngine(get())) return;
            clearPendingTransportTimer();
            transportGeneration += 1;
            set({ isPlaying: false, transportPending: null, transportError: null, transportAwaitedCommand: null });
            get().play();
        },

        /*
         * Stop, and the playhead is back where it was placed: hearing a bar
         * again is Space, Space. Only a hand on the ruler places it, so
         * nothing that plays, stops or is edited moves where Play begins.
         */
        stop: () => {
            const state = get();
            if (!state.isPlaying) return;
            if (state.isRecording) {
                finishRecording();
                return;
            }
            stopPreview();
            backToOrigin();
        },

        seek: (tick) => {
            const arr = get().arrangement;
            // Anywhere: a timeline does not end where its last clip does.
            const clamped = Math.max(0, tick);
            // No song yet: the place is kept for the one that begins there (`beginSong`).
            if (!arr) return set({ playheadTick: clamped, playOriginTick: clamped });
            const map = buildTempoMap(arr);
            const samples = tickToSample(map, clamped);
            if (!songTransport) {
                // Nothing plays the song: the playhead is where it was put.
                set({ playOriginTick: clamped, playheadTick: clamped, transportSample: samples, transportPending: null, transportError: null, transportAwaitedCommand: null, pendingSeekSample: null });
                return;
            }
            const generation = ++transportGeneration;
            if (playCommandSample >= 0) playCommandSample = samples;
            set({ playOriginTick: clamped, transportPending: 'seek', transportError: null, transportAwaitedCommand: null, pendingSeekSample: samples });
            try {
                songTransport.seek(arr, clamped);
                // Nothing plays: the playhead is where it was put, however long the engine takes to say so.
                if (!get().isPlaying) set({ playheadTick: clamped, transportSample: samples });
                armPendingTransportTimeout(generation, 'seek');
            } catch (error) {
                set({ transportPending: null, pendingSeekSample: null, transportError: `Seek failed: ${error instanceof Error ? error.message : String(error)}` });
            }
        },
        goOn: (toTick, atTick = 0) => {
            const { arrangement, seek } = get();
            if (!arrangement) return;
            if (songTransport?.goOn) songTransport.goOn(arrangement, toTick, atTick);
            else if (toTick !== null) seek(toTick);
        },
        later: async (atTick, verbs) => {
            const { arrangement, apply, comesIn } = get();
            if (!arrangement) return [];
            if (!songTransport?.later) {
                if (verbs) apply([...verbs]);
                return [];
            }
            // Shown at once, and pressed twice in a hurry the second press knows of the first.
            const tracks = { ...comesIn.find((waits) => waits.atTick === atTick)?.tracks };
            for (const verb of verbs ?? []) {
                if (verb.kind !== 'setTrackMute') continue;
                const track = arrangement.tracks.find((one) => (one.id ?? one.ref) === verb.trackId);
                if (Boolean(track?.mute) === verb.mute) delete tracks[verb.trackId];
                else tracks[verb.trackId] = !verb.mute;
            }
            const others = verbs ? comesIn.filter((waits) => waits.atTick !== atTick) : [];
            set({ comesIn: verbs && Object.keys(tracks).length ? [...others, { atTick, tracks }].sort((a, b) => a.atTick - b.atTick) : others });
            return songTransport.later(arrangement, atTick, verbs);
        },
        songAt: (atTick) => songTransport?.songAt?.(atTick) ?? get().arrangement,
        returnToStart: () => get().seek(0),
        setTempo: (tempoBpm) => {
            if (!Number.isFinite(tempoBpm)) return;
            const { arrangement, currentTick } = get();
            const wanted = Math.max(20, Math.min(300, tempoBpm));
            // Where the song changes its tempo, it is the one at the playhead that is said.
            get().apply({ kind: 'setTempo', tempoBpm: arrangement?.tempos ? (wanted * arrangement.tempoBpm) / tempoAt(arrangement, currentTick()) : wanted });
        },

        setLoopEnabled: (on) => {
            if (songTransport) {
                set({ loopEnabled: on, loopOn: on, punchEnabled: false });
                songTransport.loop();
                return;
            }
            // Nothing plays the song: only the switch moves.
            set({ loopEnabled: on, punchEnabled: on ? false : get().punchEnabled });
        },

        comeRound: (late) => { if (get().isPlaying && get().loopEnabled) songTransport?.comeRound?.(late); },

        setPunchEnabled: (on) => {
            if (songTransport) {
                if (!songTransport.record) {
                    if (on) set({ transportError: songTransport.lacks('punch') });
                    return;
                }
                // The punch is the song's punch range, taken when recording starts.
                const unlooped = on && get().loopEnabled;
                set({ punchEnabled: on, loopEnabled: on ? false : get().loopEnabled, loopOn: on ? false : get().loopOn });
                if (unlooped) songTransport.loop();
                return;
            }
            set({ punchEnabled: on, loopEnabled: on ? false : get().loopEnabled });
        },

        setClick: (on) => {
            if (songTransport) {
                if (!songTransport.click) {
                    if (on) set({ transportError: songTransport.lacks('click') });
                    return;
                }
                set({ clickEnabled: on });
                songTransport.click(on);
                return;
            }
            set({ clickEnabled: on });
        },

        setCountIn: (bars) => {
            const safe = bars === 1 || bars === 2 ? bars : 0;
            if (songTransport) {
                if (!songTransport.countIn) {
                    if (bars) set({ transportError: songTransport.lacks('count-in') });
                    return;
                }
                set({ countInBars: safe });
                songTransport.countIn(safe);
                return;
            }
            set({ countInBars: safe });
        },

        armTrack: (trackId, on, as) => {
            const arr = get().arrangement;
            const track = arr?.tracks.find((item) => (item.id ?? item.ref) === trackId);
            if (!arr || !track) return { ok: false, message: `Track ${trackId} was not found.` };
            if (songTransport) {
                const refused = songTransport.arm ? songTransport.arm(arr, trackId, on, as) : songTransport.lacks('record');
                if (refused) {
                    set({ recordError: refused });
                    return { ok: false, message: refused };
                }
                const armed = new Set(get().armedTrackIds);
                if (on) armed.add(trackId); else armed.delete(trackId);
                set({ armedTrackIds: [...armed], recordError: null });
                return { ok: true };
            }
            const armed = new Set(get().armedTrackIds);
            if (on) armed.add(trackId); else armed.delete(trackId);
            set({ armedTrackIds: [...armed], recordError: null });
            return { ok: true };
        },

        record: async () => {
            if (get().isRecording) {
                finishRecording();
                return;
            }
            const opening = songTransport?.listen?.(get().armedTrackIds);
            const shut = opening ? await opening : null;
            if (shut) {
                set({ recordError: shut });
                return;
            }
            // Pressed again while the microphone was opened, it records already.
            if (opening && get().isRecording) return;
            const state = get();
            if (!songTransport) {
                set({ recordError: `Recording could not start: ${NO_ENGINE}` });
                return;
            }
            if (!songTransport.record) {
                set({ recordError: songTransport.lacks('record') });
                return;
            }
            if (!state.arrangement || state.armedTrackIds.length === 0) {
                set({ recordError: 'Arm at least one track before recording.' });
                return;
            }
            const arr = state.arrangement;
            // From where a seek not answered yet goes, as a play starts.
            const startTick = state.transportPending === 'seek' && state.pendingSeekSample !== null
                ? sampleToTick(buildTempoMap(arr), state.pendingSeekSample)
                : state.currentTick();
            const punch = state.punchEnabled
                ? arr.locations?.find((location) => location.kind === 'punch' && location.endTick !== undefined)
                : undefined;
            try {
                songTransport.record(arr, startTick, punch ? { startTick: punch.startTick, endTick: punch.endTick! } : undefined);
            } catch (error) {
                set({ recordError: `Recording could not start: ${error instanceof Error ? error.message : String(error)}` });
                return;
            }
            const generation = ++transportGeneration;
            playCommandSample = tickToSample(buildTempoMap(arr), startTick);
            set({ isPlaying: true, isRecording: true, playOriginTick: state.isPlaying ? state.playOriginTick : startTick, recordStartTick: punch ? Math.max(startTick, punch.startTick) : startTick, ghostNotes: [], recordError: null, transportError: null, transportAwaitedCommand: null, transportPending: 'play', });
            armPendingTransportTimeout(generation, 'record');
        },

        receiveTransportFrame: (frame) => {
            const state = get();
            const pending = state.transportPending;
            // A stop that predates the Play we sent is not a stop — it is the
            // engine describing the moment before it read the command. Checked
            // FIRST, because the latch it used to trip lives past every other
            // guard and is unrecoverable once it fires.
            if (frame.motion === 0 && playCommandSample >= 0 && frame.sample <= playCommandSample) return;
            if (pending === 'play' && !isRollingMotion(frame.motion) && frame.motion !== 5) return;
            if (!pending && !state.isPlaying) {
                // Nothing is outstanding and nothing is rolling, so this frame
                // changes no position — but if we are still WEARING an error
                // from a stop that went unacknowledged, the engine agreeing that
                // it is stopped is exactly the answer we never got. Clear it, so
                // a warning dot cannot outlive the thing it was warning about.
                if (state.transportError !== null && frame.motion === 0) {
                    set({ transportError: null, transportAwaitedCommand: null });
                }
                return;
            }
            if (pending === 'seek' && state.pendingSeekSample !== null &&
                Math.abs(frame.sample - state.pendingSeekSample) > 256) {
                return;
            }
            const arr = state.arrangement;
            if (!arr) return;
            const map = buildTempoMap(arr);
            const tick = Math.max(0, sampleToTick(map, frame.sample));
            const went = !pending && state.transportMotion === 1 && frame.motion === 1;
            if (!went || !frame.loop_on) cameRound = false;
            if (!went) lateSince = undefined;
            const loop = went && frame.loop_on && frame.sample < state.transportSample ? arr.locations?.find(({ kind }) => kind === 'loop') : undefined;
            if (loop) cameRound = true;
            // This frame post-dates the command, so the send -> first-ack window
            // is over and the stale-frame guard has done its whole job. Left
            // armed it would go on dropping every later `motion: 0` at that
            // sample, and an engine that genuinely stopped could never say so.
            playCommandSample = -1;
            set({
                playheadTick: tick,
                transportSample: frame.sample,
                transportMotion: frame.motion,
                transportFrameAtMs: !went ? visualNow() : frameAt(state, frame, map.sample_rate, loop?.endTick === undefined ? 0 : tickToSample(map, loop.endTick) - tickToSample(map, loop.startTick)),
                transportPending: null,
                transportError: null,
                transportAwaitedCommand: null,
                pendingSeekSample: null,
                isPlaying: frame.motion !== 0 && state.isPlaying,
                loopOn: frame.loop_on,
                loopEnabled: frame.loop_on,
            });
            clearPendingTransportTimer();
        },

        currentTick: (at) => {
            const state = get();
            const { arrangement, playheadTick, transportFrameAtMs } = state;
            if (!arrangement || transportFrameAtMs === null || !state.isPlaying ||
                state.transportPending === 'play' || state.transportMotion !== 1) return playheadTick;
            const map = buildTempoMap(arrangement);
            // A moment ago the song may not have been where the engine last said it is.
            const elapsedSamples = (at === undefined ? Math.max(0, visualNow() - transportFrameAtMs) : at - transportFrameAtMs) * map.sample_rate / 1000;
            const sample = state.transportSample + elapsedSamples;
            const tick = sampleToTick(map, sample);
            const next = state.comesNext;
            if (next && playheadTick < next.atTick && tick >= next.atTick) return next.toTick + tick - next.atTick;
            // Between two words of the engine the loop comes round too.
            const loop = state.loopOn ? arrangement.locations?.find((location) => location.kind === 'loop') : undefined;
            if (loop?.endTick === undefined || loop.endTick <= loop.startTick || playheadTick >= loop.endTick) return tick;
            // Before it came round, the song was at the end of the loop and not in front of it.
            if (cameRound && playheadTick >= loop.startTick && tick < loop.startTick) return Math.max(loop.startTick, sampleToTick(map, tickToSample(map, loop.endTick) - (tickToSample(map, loop.startTick) - sample)));
            if (tick < loop.endTick) return tick;
            return loop.startTick + ((tick - loop.endTick) % (loop.endTick - loop.startTick));
        },
    };
});

/**
 * The transport says it is playing; the engine has not said a word.
 *
 * `isPlaying` is optimistic — it flips the instant `play()` is called and stays
 * true when the acknowledgement never comes — so this is the gap between what we
 * asked for and what was confirmed. The pill shows **Play** through it (DESIGN.md:
 * "a transport glyph that waits for the engine"), which means the press must also
 * MEAN play: HA-03 measured the button labelled Play *stopping* the song, because
 * the gesture asked `isPlaying` while the glyph asked this. One predicate, read by
 * both, is the only way a label and its action cannot drift apart.
 */
export function transportAwaitingEngine(state: ArrangementStore = useArrangementStore.getState()): boolean {
    if (!state.arrangement || !state.isPlaying) return false;
    // An unconfirmed START, and nothing else. Defined as "an error is set and we
    // think we are playing", it also swallowed a SEEK timeout on a genuinely
    // rolling song: the pill flipped to Play mid-performance and its press
    // re-issued the song from the origin, with no gesture left anywhere in the
    // product that stopped it. A recording start is deliberately NOT included —
    // the honest gesture there is the Stop the pill is already showing, which
    // finishes the take instead of orphaning it.
    if (state.transportPending === 'play') return state.transportAwaitedCommand === null && !state.isRecording;
    return state.transportError !== null && state.transportAwaitedCommand === 'play';
}

registerHistoryDriver((verbs) => {
    // Apply in the order recorded. A `document` snapshot replaces the whole
    // song, so anything around it only makes sense relative to WHERE it sits:
    // forward, `[document, ...Verbs]` means the verbs edit the song just
    // loaded; on undo `record` prepends inverses, so the same entry arrives as
    // `[...invVerbs, document]` and the restore has to come LAST — the inverse
    // verbs still belong to the song being taken away. Two passes with
    // documents forced first would restore the old song and then edit it with
    // verbs meant for the new one. So: batch consecutive arrangement `Verb`s
    // (one `applyVerbs` per run, one re-publish) and flush that batch before
    // each swap. `setArrangement` no-ops its own recording while history is
    // applying, so this cannot re-enter the log.
    let pending: Verb[] = [];
    const flush = (): void => {
        if (!pending.length) return;
        const batch = pending;
        pending = [];
        const store = useArrangementStore.getState();
        if (!store.arrangement) return;
        const { next } = applyVerbs(store.arrangement, batch);
        useArrangementStore.setState({ arrangement: next, docVersion: store.docVersion + 1 });
    };
    for (const item of verbs) {
        if (item.domain === 'arrangement') {
            pending.push(item.verb);
            continue;
        }
        if (item.domain !== 'document') continue;
        flush();
        useArrangementStore.getState().setArrangement(item.verb.arrangement, {
            history: 'record',
            transport: item.verb.transport,
        });
    }
    flush();
});

// Time was put into the song or taken out: a playhead that stands behind it goes along. One that moves is the engine's.
useArrangementStore.subscribe(({ arrangement, docVersion, isPlaying, transportPending, playheadTick, playOriginTick, seek }, before) => {
    if (docVersion === before.docVersion || !arrangement || isPlaying) return;
    const stands = transportPending === 'seek' ? playOriginTick : playheadTick;
    const tick = goneTo(arrangement, stands);
    if (tick !== stands) seek(tick);
});
