/**
 * CoreSession — a typed client of the core's line protocol over WebSocket.
 *
 * It talks to `oj serve <patch> --ws 127.0.0.1:0` (the door whose address and
 * word are in `<patch>.ws`), the same way `core/canvas/canvas.js` does:
 *
 * - greet with `hello oj 1 <word>`, expect `ok oj 1`;
 * - one request a line, answered by zero or more lines and then `ok` or
 *   `refused` (with `why <reason>` lines). Answers come back in the order the
 *   requests were sent, so requests are matched first-in, first-out;
 * - events the engine says to every client at any time: `op`, `layout`,
 *   `value`, `failed`, `print`, `problem`, `reloaded`, `audio muted|unmuted`,
 *   `underrun`, `played`, `midi here|opened|closed`, `heard`, `missing`, `recorded` (a
 *   recorder's take), `record on|off` and `took` (the timeline's recording), and for plugins `stopped`, `note`, `editor`, `edited`, `step`, `named`,
 *   `exposed`, `hidden`, `learned`, `unlearned`; `kept` (bytes kept for the library), `waved` (a song was looked at),
 *   `transport <node> ...` when a transport
 *   moves; after `sync`, `stamped` / `layout stamped`; for groups, `inside <kind> ...`
 *   (an edit of the patch inside a kind) and `kinds changed <kind>`; `here` and
 *   `gone` for the other clients on the engine (presence, never an edit).
 *
 * It keeps no truth of its own beyond what the engine said, and it has no UI
 * dependency: the graph store's projection (`coreGraph.ts`) and the protocol
 * tests both drive it. The socket constructor is injectable so tests can run it
 * against a real engine from Node (which has a global `WebSocket`) or a fake.
 */

import {
    applyOp,
    words,
    docFromLines,
    emptyDoc,
    isOpLine,
    parseAddon,
    parseKind,
    parseOp,
    parseServerLine,
    parseValueLine,
    printOp,
    editRequests,
    songOpsRequest,
    quoteText,
    unquoteText,
    type Addon,
    type CoreDoc,
    type CoreOp,
    type Kind,
    type ServerLine,
} from './protocol';
import { parseHeard, type HeardPart } from './heard';
import { parseRenderNews, type RenderNews } from './coreRenderNews';
import type { PictureSource } from './corePictureFeed';
import { parseJobNews, type JobNews } from './coreJobs';
import {
    BLOB_PIECE,
    blobLines,
    parseAudioLine,
    parseDeviceLine,
    parseInputLine,
    parsePiece,
    quoteDevice,
    parseMissingLine,
    whereNamed,
    parsePluginLine,
    parseStoredLine,
    parseTimeLine,
    type CoreAudio,
    type CoreDevice,
    type CoreInput,
    type CorePiece,
    type CorePlugin,
    type CoreTime,
    type MissingBlob,
    type StoredBlob,
} from './coreLive';

/** The version of the conversation, as said in `hello oj 1`. */
export const PROTOCOL_VERSION = 1;

/** Where a session stands. */
export type CoreStatus = 'idle' | 'connecting' | 'live' | 'retrying' | 'refused' | 'closed';

/** What the engine answered to one request. */
export interface CoreAnswer {
    ok: boolean;
    /** The answer's lines before `ok`/`refused` (`undo`, `is`, `kind`, `at`, `why`, `pixels`, ...). */
    lines: ServerLine[];
    /** The `why` lines of a refusal. */
    reasons: string[];
    /** True when the connection went away before the answer came. */
    gone?: boolean;
    /** With `gone`: the request was never sent (there was no connection), so nothing of it was done. */
    unsent?: boolean;
}

/** How the lines of an edit are asked for (see {@link CoreSession.edit}). */
interface EditOptions {
    /** Every line at once, so they land between the same two blocks. */
    together?: boolean;
    /** Ask on while fewer lines than this wait for their answer (1: each request waits for the one before). */
    ahead?: number;
}

/** What an edit did: the ops that undo it, last first, or why it was refused. */
export interface CoreEditResult {
    ok: boolean;
    undo: string[];
    reasons: string[];
    gone?: boolean;
    /**
     * With `gone`: the connection went away while the lines were being asked
     * for, so the engine may have taken some of them. `undo` then takes back
     * those it said it took, and `took` holds them.
     */
    unknown?: boolean;
    took?: string[];
}

/** The patch, its layout and the kinds, as one consistent read. */
export interface CoreSnapshot {
    kinds: Map<string, Kind>;
    patch: CoreDoc;
    layout: CoreDoc;
    /** Set when the layout file could not be read; the layout is then empty. */
    layoutProblem?: string;
}

/** A stretch of what a speaker played: whole bars up to the last bar line, the last phrase, or between two frames. */
export type HeardWhat = 'phrase' | { bars: number } | { from: number; to: number };

/** A stretch that lies beside the patch as a sound. */
export interface KeptPast {
    constant: string;
    seconds: number;
    /** How long ago it ended when the engine told of it, in seconds, where that is known. */
    ended?: number;
}

/** Bytes past this are written beside the engine (`READ_IN_PLACE` in `core/oj/src/serve.rs`), and take a while to be answered. */
const LARGE_BLOB = 1 << 20;
/** The longest a kept stretch is waited for, in milliseconds. */
const KEPT_WITHIN = 20_000;

/** Events a session emits. */
export interface CoreSessionEvents {
    status: (status: CoreStatus, detail?: string) => void;
    /** A fresh snapshot: after connecting, reconnecting, or a `reloaded`. */
    loaded: (snapshot: CoreSnapshot) => void;
    /**
     * An op on the patch, from anyone (ourselves included). `echo` is true
     * for an op this session asked for in an {@link CoreSession.edit} that
     * is still under way: the engine's word that it took it.
     */
    op: (op: CoreOp, line: string, echo: boolean) => void;
    /** An op on the layout, from anyone; `echo` as for `op`. */
    layout: (op: CoreOp, line: string, echo: boolean) => void;
    /** No {@link CoreSession.edit} is under way any more. */
    settled: () => void;
    /** An op on the song beside the patch, from anyone (ourselves included). */
    song: (op: CoreOp, line: string, echo: boolean) => void;
    /** The song file was changed by something else and taken over (`song reloaded`): read it again. */
    songReloaded: () => void;
    /** The song was read ({@link CoreSession.loadSong}). */
    songRead: () => void;
    /** The client that wrote the project's steps down is gone (`steps free`): `steps pen` asks to do it from now on. */
    stepsFree: () => void;
    value: (ref: string, value: string) => void;
    failed: (reason: string) => void;
    print: (node: string, text: string) => void;
    problem: (reason: string) => void;
    /** What of the song waits for a beat: `off`, and then `<beat> <op>; <op>` for each. */
    cue: (rest: string) => void;
    /** What comes after this patch: `off`, `opens|ready|waits "<patch>"`, `on "<patch>" <door>` or `failed "<patch>" "<why>"`. */
    next: (rest: string) => void;
    /** `allowed <kind>`: the person allowed a worker or a written kind; the kinds are read again. */
    allowed: (kind: string) => void;
    reloaded: () => void;
    stamped: (line: string) => void;
    layoutStamped: (line: string) => void;
    /** Someone muted the sound card or gave it the patch again (`audio muted|unmuted`). */
    muted: (muted: boolean) => void;
    /**
     * The device, input, rate or latency changed (`audio changed`): a client
     * asked for it, or a device was lost and opened again. Ask `audio` anew.
     */
    audioChanged: () => void;
    /** An add-on was added or removed, here or by anyone (`addons changed`): ask {@link CoreSession.addons} anew. */
    addonsChanged: () => void;
    /** The sources of live video are others now ({@link CoreSession.videos}). */
    videosChanged: () => void;
    /** The card was given silence because the engine was late (at most once a second). */
    underrun: (times: number, ms: number) => void;
    /** Another client, or a MIDI input of the computer (`midi:<n>`), played a note. */
    played: (node: string, words: string) => void;
    /** This page played a note: the request, as it goes out. */
    noted: (line: string) => void;
    /** A MIDI input of the computer was there when the engine first looked (`here`), was plugged in (`opened`) or pulled out (`closed`). */
    midi: (how: 'here' | 'opened' | 'closed', name: string) => void;
    /** What a MIDI input sent, once `hear on` was asked: a note, a controller or a pitch bend, in bytes. */
    heard: (device: string, bytes: number[]) => void;
    /** The patch names a blob whose bytes are not here (`missing blob:<hash>...`). */
    missing: (rest: string) => void;
    /** A song asked for with `wave <hash>` was looked at: ask again for its beat and its drawing. */
    waved: (hash: string) => void;
    /** A recorder kept a take beside the patch, or a speaker what it played (`past`, the number {@link CoreSession.keepPast} waits for; `ended`, how many seconds ago the stretch ended; `keep` when it was a press on the speaker's `keep` input, for that many bars, 0 the phrase, and this page is the one to place it): `recorded <node> blob:<hash>:<name>.wav <seconds> [past=<n> [ended=<seconds>] [keep=<bars>]]`. */
    recorded: (node: string, constant: string, seconds: number, past?: number, ended?: number, keep?: number) => void;
    /** The timeline started or stopped recording: `record on [punch=<from>-<to>]` or `record off`. */
    record: (on: boolean, punch: [from: number, to: number] | null) => void;
    /** A sound a node holds, asked for with `take <node> <number>`, is kept: `taken <node> <number> blob:<hash>:<name>.wav <seconds>`. */
    taken: (node: string, number: number, constant: string, seconds: number) => void;
    /** A pass the timeline recorded went into the song, after its `song` ops: `took <track> <clip> <source>`. */
    took: (track: string, clip: string, source: string) => void;
    /** A plugin node stopped (its host crashed or hung): `stopped <node> "<why>"`. */
    stopped: (node: string, why: string) => void;
    /** What a plugin node has to say once: a plugin that is missing, native code that runs. */
    note: (text: string) => void;
    /** A plugin's own editor opened or closed. */
    editor: (node: string, open: boolean) => void;
    /** A person changed a plugin in its editor: the op that undoes the whole gesture. */
    edited: (node: string, undo: string) => void;
    /**
     * The next `count` `edited` lines of this node are one step of the person here, whose window it was done in:
     * `more` of the step before, when that is the newest. `owes`: the state it left is named soon ({@link CoreSessionEvents.named}).
     * `bare`: the inputs the patch gave nothing before.
     */
    step: (node: string, count: number, how: { more: boolean; owes: boolean; bare: string[] }) => void;
    /** The state of a node's plugin was named in the patch by itself, or did not have to be. */
    named: (node: string) => void;
    /**
     * A plugin kind's ports changed (`exposed`, `hidden`, `learned`). The
     * kinds are read again by the session itself, so faces get the new port.
     */
    ports: (what: 'exposed' | 'hidden' | 'learned', ref: string) => void;
    /** A client took a node's `learn` back (`unlearn`): the node waits for no control any more. */
    unlearned: (node: string) => void;
    /**
     * Bytes are beside the patch now: the library has one more. Sent with `keep` (`kept <hash>`), or a result's
     * picture kept with `results keep <picture>` (`kept <hash> <picture>`), when `from` is that picture's hash.
     */
    kept: (hash: string, from?: string) => void;
    /**
     * A transport's status line, `transport <node> playing|paused|stopped|counting
     * position=... bar=... beat=... bpm=... meter=... frame=...`: said to every
     * client when a transport plays, pauses, seeks or changes tempo or meter,
     * and in answer to a `transport` request. `rest` is the line after `transport `.
     */
    transport: (node: string, rest: string) => void;
    /**
     * Whether the engine plays in time with other programs through Ableton
     * Link, and with how many: `link on|off peers=<n> why="..."`, said to every
     * client when it changes, and in answer to a `link` request. `rest` is the
     * line after `link `.
     */
    link: (rest: string) => void;
    /**
     * How a machine that plays in time over MIDI's clock is:
     * `clock "<name>" leads=.. follows=..`, or `clock "<name>" gone`. `rest` is
     * the line after `clock `.
     */
    clock: (rest: string) => void;
    /**
     * A scan for plugins that a client asked for is done (`scan`): the files
     * it left out (`left-out` lines, said just before) and what it counted,
     * or why it could not scan. The session reads the kinds again by itself.
     */
    scanned: (result: CoreScan) => void;
    /** The sounds of the plugins on the engine's computer were read again (`sounds changed`). */
    soundsRead: () => void;
    /** A plugin node's plugin took the sound it was told to load, by its file and key (`sounded <node> "<file>" "<key>"`). */
    sounded: (node: string, file: string, key: string) => void;
    /** A file a scan was to read first is read (`scan first "<file>"`), and the scan goes on: its kinds, which the session has read by now. */
    found: (file: string, kinds: readonly string[]) => void;
    /**
     * The patch or layout inside a kind made of a patch changed, or its ports
     * did (`inside <kind> <op|layout op|port line>`). A copy this session
     * holds of that kind's inside is kept current before this is said.
     */
    inside: (kind: string, rest: string) => void;
    /** The inside of a kind made of a patch was read, whole, by {@link CoreSession.readInside}. */
    insideRead: (kind: string) => void;
    /** The kinds were read again after `kinds changed <kind>` (a group was made, a port changed). */
    kinds: (kinds: Map<string, Kind>) => void;
    /**
     * A `kinds` answer was heard, by {@link CoreSession.load} or
     * {@link CoreSession.loadKinds}: said at once, before any line after it,
     * so what it says is the engine's word as of that answer.
     */
    kindsRead: (kinds: ReadonlyMap<string, Kind>) => void;
    /**
     * Another client on the engine said what it shows of itself
     * (`here <client> <fields>`), or `who` listed one. Never this session's own.
     */
    here: (client: string, fields: string) => void;
    /** A client that had said `here` left the engine (`gone <client>`). */
    gone: (client: string) => void;
    /**
     * News of a render, whoever asked for it (`render <n> progress|note|failed|cancelled`,
     * `rendered <n> ...`): every client hears it, so `n` says whose it is.
     */
    render: (id: number, news: RenderNews) => void;
    /** A worker's job, from an engine that runs jobs beside the patch: `job <node> waiting|started|progress ...|done ...|failed ...|stopped` (`coreJobs.ts`). */
    job: (node: string, news: JobNews) => void;
    /** A node's live latch was turned on or off on this machine (`live <node> on|off`): the engine presses it by itself while on (`coreJobs.ts`). */
    live: (node: string, on: boolean) => void;
}

/** The patch inside a kind made of a patch, and its own layout. */
export interface CoreInside {
    patch: CoreDoc;
    layout: CoreDoc;
}

/** Whether a line is a request the edit path asks for whose undo lines come whole (`inside`, `group`, `ungroup`). */
function isWholeEditLine(line: string): boolean {
    return /^(inside \S+ |group \S+ \S+|ungroup \S+$)/.test(line);
}

/** What a scan for plugins found, as `left-out` and `scanned` lines said it. */
export interface CoreScan {
    ok: boolean;
    /** Plugin kinds found, files probed now and files known already. */
    kinds: number;
    probed: number;
    known: number;
    /** Files left out because their plugin failed while it was read, with why. */
    leftOut: Array<{ file: string; why: string }>;
    /** Why there was no scan (`scanned failed "<why>"`). */
    failed?: string;
}

/** A sound a plugin says it has (`sound <kind> "<name>" "<words>" "<file>" "<key>"`). */
export interface PluginSound {
    /** The kind that plays it. */
    kind: string;
    name: string;
    /** What it is and who made it, as the plugin says it. */
    words: string;
    /** Where it is: what the engine is told to load it. */
    file: string;
    key: string;
}

/** One parameter of a plugin node, as `params <node>` lists it. */
export interface CoreParam {
    index: number;
    /** The port name it has, or the name it is reached by in `more`. */
    name: string;
    /** Whether it is a port of the node (true) or reached by name in `more`. */
    port: boolean;
}

type Listeners = { [K in keyof CoreSessionEvents]: Set<CoreSessionEvents[K]> };

/** The parts of a WebSocket this client uses, so a test can hand in a fake. */
export interface SocketLike {
    readyState: number;
    send(data: string): void;
    close(): void;
    onopen: ((event: unknown) => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onclose: ((event: unknown) => void) | null;
    onerror: ((event: unknown) => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

/** Opens a sound input by its name, and says whether it is still the choice then. Fails with why not, in words for a person. */
export type OpenInput = (name: string) => Promise<boolean>;

interface CoreSessionOptions {
    /** The door, such as `ws://127.0.0.1:41234`. */
    url: string;
    /** The secret word written beside the address in `<patch>.ws`. */
    word: string;
    /** How to open a socket. Defaults to the global `WebSocket`. */
    socket?: SocketFactory;
    /** Where the patch's pictures come from as they change, for an engine in this page. */
    pictures?: PictureSource;
    /** See {@link CoreSession.openInput}. */
    openInput?: OpenInput;
    /** Reconnect after the engine goes away (default true). */
    reconnect?: boolean;
    /** Longest wait between reconnect attempts, in ms (default 5000). */
    maxBackoffMs?: number;
    /** Load the snapshot by itself after every (re)connect and `reloaded` (default true). */
    autoLoad?: boolean;
}

const OPEN = 1;

/** Answer lines: what belongs to the request being answered, never an event. */
const ANSWER_HEADS = new Set([
    'addon', 'always',
    // `steps` answers a `steps-line` for each, where the next ones begin, and whether this client writes them down.
    'steps-line', 'steps-next', 'steps-pen',
    'undo', 'undos', 'is', 'kind', 'at', 'why', 'pixels', 'time', 'notes', 'blob',
    // `audio` answers a second line for the sound input; `plugins`, `params` and `learn` their own.
    'input', 'plugin', 'latency', 'param', 'learning', 'scanning',
    // `devices` answers an `output` line for each device and an `input` line for each input.
    // `audio` answers a `route` line for each node routed to a device of its own.
    'output', 'route',
    // `blobs` answers a `stored` line a blob, `keep` with `keeping`, `bind` with `binding`.
    'stored', 'keeping', 'binding',
    // `who` answers with this client's number first.
    'you',
    // `workflow add` answers `workflow <kind>`.
    'workflow',
    // `wave <hash>` answers what was found in a song, the frames of its hits, and a `bands` line for each piece of its drawing.
    'wave', 'hits', 'bands',
    // `song sound <hash>` answers what the song says of a sound kept beside the patch.
    'sound',
    // `render` answers with the render's number, `render cancel` with the one it stops.
    'rendering', 'cancelling',
    // `results <node>` answers a `result` line a kept result, `jobs` a `running` or `waiting` line a job
    // and a `preview` line for what one that runs has shown.
    'result', 'running', 'waiting', 'preview',
    // `make <node>` answers what the press came to.
    'making',
    // `hash <node.port>` answers which bytes an output holds.
    'hash',
    // `comfyui page` answers where the page shows ComfyUI's own.
    'comfyui-page',
    // `videos` answers a `video` line a source of live video.
    'video',
    // `tap <node.port>` answers the samples it carried.
    'tap',
    'pour',
    // `past <speaker>` answers what it played last, and `keep` that a stretch of it is being kept (`keeping`).
    'past',
]);

/** A request of an edit that the engine took: its lines, and those that take them back. */
interface Step {
    lines: readonly string[];
    undo: string[];
}

/** `layout ` or `song ` in front of an op of theirs. */
const prefixOf = (line: string) => (isWholeEditLine(line) ? '' : (/^(layout|song) /.exec(line)?.[0] ?? ''));

/** The lines that undo a request of an edit, from its answer: prefixed as its lines are. */
const undoLines = (lines: readonly string[], answer: CoreAnswer) => answer.lines.filter((l) => l.head === 'undo').map((l) => `${prefixOf(lines[0]!)}${l.rest}`);

interface Waiting {
    line: string;
    lines: ServerLine[];
    /** Runs the moment the answer is heard, before any later line is: for state that later lines change. */
    heard?: (answer: CoreAnswer) => void;
    done: (answer: CoreAnswer) => void;
    /** What was told of kinds while this request was the next to be answered, with the text told (see {@link CoreSession.toldOf}). */
    told?: Array<{ what: string; text: string }>;
}

/** How much was told of a kind's inside or ports: all of it, and how much of that was not this session's own asking. */
interface Told {
    total: number;
    others: number;
}

export class CoreSession {
    url: string;
    private word: string;
    private readonly makeSocket: SocketFactory;
    private readonly reconnect: boolean;
    private readonly maxBackoffMs: number;
    private readonly autoLoad: boolean;
    private snapshots = 0;
    private socket: SocketLike | null = null;
    private waiting: Waiting[] = [];
    private waitingHead = 0;

    private peekWaiting(): Waiting | undefined {
        return this.waiting[this.waitingHead];
    }

    private shiftWaiting(): Waiting | undefined {
        if (this.waitingHead >= this.waiting.length) return undefined;
        const item = this.waiting[this.waitingHead]!;
        this.waiting[this.waitingHead++] = undefined as unknown as Waiting;
        if (this.waitingHead >= this.waiting.length) {
            this.waiting.length = 0;
            this.waitingHead = 0;
        } else if (this.waitingHead >= 64 && this.waitingHead * 2 >= this.waiting.length) {
            this.waiting = this.waiting.slice(this.waitingHead);
            this.waitingHead = 0;
        }
        return item;
    }

    private failWaiting(): void {
        const list = this.waiting;
        const start = this.waitingHead;
        this.waiting = [];
        this.waitingHead = 0;
        for (let i = start; i < list.length; i++) {
            const request = list[i]!;
            request.done({ ok: false, lines: request.lines, reasons: [], gone: true });
        }
    }
    private greeting: ((ok: boolean, line: string) => void) | null = null;
    /** The node whose plugin's state the next op names by itself. */
    private naming = '';
    private tries = 0;
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    private closedByUs = false;
    private everLive = false;
    private readonly listeners: Listeners = {
        status: new Set(), loaded: new Set(), op: new Set(), layout: new Set(), song: new Set(), songReloaded: new Set(), songRead: new Set(), stepsFree: new Set(), value: new Set(),
        failed: new Set(), print: new Set(), problem: new Set(), next: new Set(), allowed: new Set(), reloaded: new Set(),
        stamped: new Set(), layoutStamped: new Set(), muted: new Set(), audioChanged: new Set(), addonsChanged: new Set(), videosChanged: new Set(), underrun: new Set(),
        played: new Set(), noted: new Set(), midi: new Set(), heard: new Set(), missing: new Set(), recorded: new Set(), record: new Set(), cue: new Set(), took: new Set(), stopped: new Set(),
        note: new Set(), editor: new Set(), edited: new Set(), step: new Set(), named: new Set(), ports: new Set(), transport: new Set(), link: new Set(), clock: new Set(),
        waved: new Set(), taken: new Set(),
        scanned: new Set(), soundsRead: new Set(), sounded: new Set(), found: new Set(), unlearned: new Set(), inside: new Set(), insideRead: new Set(), kinds: new Set(), kindsRead: new Set(),
        kept: new Set(), here: new Set(), gone: new Set(), render: new Set(), job: new Set(), live: new Set(),
        settled: new Set(),
    };
    /** The lines asked for by edits under way and not answered yet, each with how many times. */
    private readonly editing = new Map<string, number>();
    /** How many {@link edit} calls are under way. */
    private edits = 0;
    /** How many of them are of several lines, which are heard at once. */
    private holds = 0;
    /** What the engine said to the `hold` they began with. */
    private held: Promise<CoreAnswer> | null = null;
    /** The work that has its turn, and all that waits for one ({@link inTurn}). */
    private turn: Promise<void> | null = null;
    /** `left-out` lines heard since the last `scanned`. */
    private leftOut: Array<{ file: string; why: string }> = [];

    /** The current status. */
    status: CoreStatus = 'idle';
    /** The last value said for each watched output. */
    readonly values = new Map<string, string>();
    /** The outputs this session watches; watched again after a reconnect. */
    readonly watched = new Set<string>();
    /** The patch and layout as the engine last said them, kept current by `op`/`layout` events. */
    patch: CoreDoc = emptyDoc();
    layout: CoreDoc = emptyDoc();
    /**
     * The song beside the patch (`<patch>.song`) as the engine last said it:
     * read with {@link loadSong}, kept current by `song` events.
     */
    song: CoreDoc = emptyDoc();
    /**
     * Whether {@link song} is what the engine holds: false from a `song
     * reloaded` (the file changed under it) until the song is read again.
     */
    songCurrent = true;
    kinds = new Map<string, Kind>();
    /** The insides of kinds made of a patch this session read (`inside <kind>`), kept current by `inside` events. */
    readonly insides = new Map<string, CoreInside>();
    /** The patches of insides being read, their layout not heard yet. */
    private readonly arriving = new Map<string, CoreDoc>();
    /**
     * How many times something was told of a kind: `inside <kind>` for its
     * patch inside (an op told inside it), `ports <kind>` for its ports
     * (`kinds changed <kind>`); and how many of those were this session's own
     * edit, told in answer to it. A reconnect or a reload counts for every
     * kind, as someone else's.
     */
    private readonly toldAt = new Map<string, { total: number; own: number }>();
    private toldToAll = 0;
    private kindsToldToAll = 0;
    /** {@link toldOf} for every kind as it was when the kinds held now were heard. */
    private kindsHeard: { at: Map<string, { total: number; own: number }>; all: number; kindsAll: number } | null = null;

    /** Where the patch's pictures come from as they change, for an engine in this page. */
    readonly pictures?: PictureSource;
    /**
     * Opens the sound input of an engine in this page, before `audio input` asks
     * for it. The browser asks the person, who may take their time or never
     * answer, and what waited for that on the line would wait with them: every
     * edit, every note and Stop.
     */
    readonly openInput?: OpenInput;

    constructor(options: CoreSessionOptions) {
        this.pictures = options.pictures;
        this.openInput = options.openInput;
        this.url = options.url;
        this.word = options.word;
        this.reconnect = options.reconnect ?? true;
        this.maxBackoffMs = options.maxBackoffMs ?? 5000;
        this.autoLoad = options.autoLoad ?? true;
        this.makeSocket = options.socket ?? ((url) => {
            const Socket = (globalThis as { WebSocket?: new (url: string) => SocketLike }).WebSocket;
            if (!Socket) throw new Error('no WebSocket in this environment');
            return new Socket(url);
        });
    }

    /** Listen to an event. Returns the function that stops listening. */
    on<K extends keyof CoreSessionEvents>(event: K, listener: CoreSessionEvents[K]): () => void {
        (this.listeners[event] as Set<CoreSessionEvents[K]>).add(listener);
        return () => (this.listeners[event] as Set<CoreSessionEvents[K]>).delete(listener);
    }

    private emit<K extends keyof CoreSessionEvents>(event: K, ...args: Parameters<CoreSessionEvents[K]>): void {
        for (const listener of this.listeners[event]) {
            try {
                (listener as (...a: Parameters<CoreSessionEvents[K]>) => void)(...args);
            } catch (error) {
                // A listener's fault must not stop the lines that follow.
                console.error(`[CoreSession] ${event} listener failed`, error);
            }
        }
    }

    private setStatus(status: CoreStatus, detail?: string): void {
        // Each connection reads the patch afresh: what was read over the last
        // one may be out of date by the time this one is live.
        if (status === 'connecting' || status === 'retrying') this.snapshots = 0;
        this.status = status;
        this.emit('status', status, detail);
    }

    /**
     * Have I read what the engine serves? True once a snapshot has been
     * loaded over this connection (a reconnect asks again). A session that does not load by itself (`autoLoad: false`)
     * leaves that to its owner and says true: the owner knows.
     */
    get hasSnapshot(): boolean {
        return this.snapshots > 0 || !this.autoLoad;
    }

    /**
     * Open the conversation. Resolves once greeted (and, with `autoLoad`, once the
     * first snapshot is in); rejects if the engine turns the word away or cannot
     * be reached on the first attempt.
     */
    connect(): Promise<void> {
        this.closedByUs = false;
        return new Promise((resolve, reject) => {
            let settled = false;
            const offStatus = this.on('status', (status, detail) => {
                if (settled) return;
                // `closed` is the end: a session that does not reconnect lost its engine before it was ready, or it was closed.
                if (status === 'refused' || status === 'closed' || (status === 'retrying' && !this.everLive)) {
                    settled = true;
                    offStatus();
                    offLoaded();
                    reject(new Error(detail ?? `the engine at ${this.url} did not take the conversation`));
                } else if (status === 'live' && !this.autoLoad) {
                    settled = true;
                    offStatus();
                    offLoaded();
                    resolve();
                }
            });
            const offLoaded = this.on('loaded', () => {
                if (settled) return;
                settled = true;
                offStatus();
                offLoaded();
                resolve();
            });
            this.open();
        });
    }

    private open(): void {
        this.retryTimer = null;
        // After a loss `lost` has said `retrying` already.
        if (this.status !== 'retrying') this.setStatus('connecting');
        let socket: SocketLike;
        try {
            socket = this.makeSocket(this.url);
        } catch (error) {
            this.lost(error instanceof Error ? error.message : String(error));
            return;
        }
        this.socket = socket;
        let greeted = false;
        let turnedAway = false;
        socket.onopen = () => {
            this.greeting = (ok, line) => {
                this.greeting = null;
                if (!ok) {
                    turnedAway = true;
                    this.setStatus('refused', `the engine turned the word away: ${line}`);
                    socket.close();
                    return;
                }
                greeted = true;
                this.tries = 0;
                this.everLive = true;
                this.setStatus('live');
                void this.afterGreeting();
            };
            socket.send(`hello oj ${PROTOCOL_VERSION} ${this.word}`);
        };
        socket.onmessage = (message) => {
            const text = typeof message.data === 'string' ? message.data : String(message.data);
            const len = text.length;
            let start = 0;
            while (start <= len) {
                const nl = text.indexOf('\n', start);
                const end = nl < 0 ? len : nl;
                const trimmedEnd = end > start && text.charCodeAt(end - 1) === 13 ? end - 1 : end;
                if (trimmedEnd > start) this.hear(start === 0 && trimmedEnd === len ? text : text.slice(start, trimmedEnd));
                if (nl < 0) break;
                start = nl + 1;
            }
        };
        socket.onerror = () => {
            // `onclose` follows and decides what to do.
        };
        socket.onclose = () => {
            if (this.socket === socket) this.socket = null;
            this.failWaiting();
            this.greeting = null;
            if (turnedAway || this.closedByUs) {
                if (this.closedByUs) this.setStatus('closed');
                return;
            }
            this.lost(greeted ? 'the engine went away' : 'the engine is not answering');
        };
    }

    private lost(why: string): void {
        if (!this.reconnect || this.closedByUs) {
            this.setStatus('closed', why);
            return;
        }
        this.setStatus('retrying', why);
        const wait = Math.min(this.maxBackoffMs, 400 * 2 ** this.tries++);
        this.retryTimer = setTimeout(() => this.open(), wait);
    }

    private async afterGreeting(): Promise<void> {
        // Whatever was told before, more may have changed while away.
        this.toldToAll++;
        // Watches are per conversation: say them again after a reconnect.
        for (const ref of this.watched) void this.request(`watch ${ref}`);
        // What was read inside kinds may have changed while the engine was away.
        this.insides.clear();
        this.arriving.clear();
        this.naming = '';
        if (this.autoLoad) await this.load();
    }

    /**
     * Talk to the engine at a new door, or with a new word: what a person does
     * when the engine was started again (each start makes a new word, and it may
     * listen on a new port). Whatever this session was doing is let go, and the
     * conversation starts over: greeting, watches, snapshot.
     */
    retarget(target: { url?: string; word: string }): Promise<void> {
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = null;
        const old = this.socket;
        this.socket = null;
        if (old) {
            old.onopen = old.onmessage = old.onerror = old.onclose = null;
            try {
                old.close();
            } catch {
                // Already gone.
            }
        }
        this.failWaiting();
        this.greeting = null;
        this.url = target.url ?? this.url;
        this.word = target.word;
        this.tries = 0;
        this.status = 'idle';
        return this.connect();
    }

    /** End the conversation for good (no reconnect). */
    close(): void {
        this.closedByUs = true;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = null;
        const socket = this.socket;
        if (socket && socket.readyState === OPEN) {
            try {
                socket.send('bye');
            } catch {
                // Already going.
            }
        }
        socket?.close();
        if (!socket) this.setStatus('closed');
    }

    private hear(line: string): void {
        if (!line) return;
        if (this.greeting) {
            this.greeting(line.trim() === `ok oj ${PROTOCOL_VERSION}`, line);
            return;
        }
        const said = parseServerLine(line);
        const { head, rest } = said;
        switch (head) {
            case 'ok':
            case 'refused': {
                const request = this.shiftWaiting();
                if (!request) return;
                const reasons = request.lines.filter((l) => l.head === 'why').map((l) => l.rest);
                const answer = { ok: head === 'ok', lines: request.lines, reasons };
                if (answer.ok) this.ownTold(request);
                request.heard?.(answer);
                request.done(answer);
                return;
            }
            case 'op': {
                const op = safeOp(rest);
                if (!op) return;
                applyOp(this.patch, op);
                this.emit('op', op, rest, this.isEcho(rest));
                const named = this.naming;
                this.naming = '';
                if (named) this.emit('named', named);
                return;
            }
            case 'layout': {
                if (rest.startsWith('stamped ')) {
                    this.attachToSync(said);
                    this.emit('layoutStamped', rest.slice('stamped '.length));
                    return;
                }
                const op = safeOp(rest);
                if (!op) return;
                applyOp(this.layout, op);
                this.emit('layout', op, rest, this.isEcho(`layout ${rest}`));
                return;
            }
            case 'song': {
                if (rest === 'reloaded') {
                    this.songCurrent = false;
                    this.emit('songReloaded');
                    return;
                }
                const op = safeOp(rest);
                if (!op) return;
                applyOp(this.song, op);
                this.emit('song', op, rest, this.isEcho(`song ${rest}`));
                return;
            }
            case 'value': {
                const { ref, value } = parseValueLine(rest);
                this.values.set(ref, value);
                if (this.peekWaiting()?.line.startsWith('watch ')) this.peekWaiting()!.lines.push(said);
                this.emit('value', ref, value);
                return;
            }
            case 'stamped':
                this.attachToSync(said);
                this.emit('stamped', rest);
                return;
            case 'steps':
                if (rest === 'free') this.emit('stepsFree');
                return;
            case 'failed':
                this.emit('failed', rest);
                return;
            case 'print': {
                const gap = rest.indexOf(' ');
                this.emit('print', gap < 0 ? rest : rest.slice(0, gap), gap < 0 ? '' : rest.slice(gap + 1));
                return;
            }
            case 'problem':
                this.emit('problem', rest);
                return;
            case 'inside': {
                const gap = rest.indexOf(' ');
                if (gap < 0) return;
                const kind = rest.slice(0, gap);
                const line = rest.slice(gap + 1);
                const held = this.insides.get(kind);
                // A port is told inside too, and as `kinds changed`: it is counted there.
                if (!/^(layout|in|out|remove) /.test(line)) this.tell(`inside ${kind}`, line);
                const layout = line.startsWith('layout ');
                // Of one being read, the layout is still to be heard, with this in it.
                for (const doc of layout ? [held?.layout] : [held?.patch, this.arriving.get(kind)]) {
                    const op = doc && safeOp(layout ? line.slice('layout '.length) : line);
                    if (op) applyOp(doc, op);
                }
                this.emit('inside', kind, line);
                return;
            }
            case 'kinds':
                // `kinds changed <kind>`: a group was made, or a port of one changed.
                if (rest.startsWith('changed')) {
                    const kind = rest.slice('changed'.length).trim();
                    if (kind) this.tell(`ports ${kind}`, '');
                    else this.kindsToldToAll++;
                }
                if (rest.startsWith('changed') && this.autoLoad) void this.loadKinds();
                return;
            case 'allowed':
                // `allowed <kind>`: the person allowed a worker (`oj grant`, or the desktop app for them):
                // the kinds are read again, so a card shows Make in place of Allow.
                this.emit('allowed', rest.trim());
                if (this.autoLoad) void this.loadKinds();
                return;
            case 'reloaded':
                // The files changed on disk: what was read of the insides may be old.
                this.insides.clear();
                this.toldToAll++;
                this.emit('reloaded');
                if (this.autoLoad) void this.load();
                return;
            case 'audio':
                // `audio muted|unmuted` is said to everyone; `audio device=...`
                // and `audio off` answer a request.
                if (rest === 'muted' || rest === 'unmuted') this.emit('muted', rest === 'muted');
                else if (rest === 'changed') this.emit('audioChanged');
                else this.peekWaiting()?.lines.push(said);
                return;
            case 'addons':
                if (rest === 'changed') this.emit('addonsChanged');
                return;
            case 'videos':
                // `videos away <why>` answers a request; `videos changed` is said to everyone.
                if (rest === 'changed') this.emit('videosChanged');
                else this.peekWaiting()?.lines.push(said);
                return;
            case 'underrun': {
                const [times, ms] = rest.split(/\s+/).map(Number);
                this.emit('underrun', times ?? 0, ms ?? 0);
                return;
            }
            case 'played': {
                const gap = rest.indexOf(' ');
                if (gap > 0) this.emit('played', rest.slice(0, gap), rest.slice(gap + 1));
                return;
            }
            case 'midi': {
                // `midi here|opened <n> "<name>"` and `midi closed "<name>"` are news; `midi <n> "<name>"` answers `notes`.
                const news = /^(here|opened|closed) (?:\d+ )?(.*)$/.exec(rest);
                if (news) this.emit('midi', news[1] as 'here' | 'opened' | 'closed', unquoteText(news[2]!));
                else this.peekWaiting()?.lines.push(said);
                return;
            }
            case 'heard': {
                const found = /^(".*") ([0-9a-f ]+)$/i.exec(rest);
                if (found) this.emit('heard', unquoteText(found[1]!), found[2]!.trim().split(' ').map((byte) => parseInt(byte, 16)));
                return;
            }
            case 'missing': {
                const first = this.peekWaiting();
                if (first && /^(missing|sync)$/.test(first.line)) first.lines.push(said);
                this.emit('missing', rest);
                return;
            }
            case 'waved':
                return this.emit('waved', rest);
            case 'recorded': {
                const [node, constant, seconds, ...more] = rest.split(' ');
                const said = new Map(more.map((word) => word.split('=') as [string, string]));
                const number = (key: string) => (said.has(key) ? Number(said.get(key)) : undefined);
                if (node && constant) this.emit('recorded', node, constant, Number(seconds) || 0, number('past'), number('ended'), number('keep'));
                return;
            }
            case 'taken': {
                const [node, number, constant, seconds] = rest.split(' ');
                if (node && constant?.startsWith('blob:')) this.emit('taken', node, Number(number), constant, Number(seconds) || 0);
                return;
            }
            case 'record': {
                // Also the answer to a `record` request: kept for it.
                if (this.peekWaiting()?.line.startsWith('record')) this.peekWaiting()!.lines.push(said);
                const [state, punch] = rest.split(' ');
                const range = /^punch=([0-9.e+-]+)-([0-9.e+-]+)$/.exec(punch ?? '');
                if (state === 'on' || state === 'off') this.emit('record', state === 'on', range ? [Number(range[1]), Number(range[2])] : null);
                return;
            }
            case 'took': {
                const [track, clip, source] = rest.split(' ');
                if (track && clip && source) this.emit('took', track, clip, source);
                return;
            }
            case 'stopped': {
                const gap = rest.indexOf(' ');
                this.emit('stopped', gap < 0 ? rest : rest.slice(0, gap), gap < 0 ? '' : unquoteText(rest.slice(gap + 1)));
                return;
            }
            case 'note':
                this.emit('note', rest);
                return;
            case 'editor': {
                const [node, state] = rest.split(' ');
                if (node) this.emit('editor', node, state === 'open');
                return;
            }
            case 'step': {
                const [node, count, ...how] = rest.split(' ');
                const bare = how.find((word) => word.startsWith('bare='))?.slice(5).split(',') ?? [];
                if (node && Number(count) > 0) this.emit('step', node, Number(count), { more: how.includes('more'), owes: how.includes('owes'), bare });
                return;
            }
            case 'named':
                // Told with the op that comes right after it, so that nothing done here comes between the two.
                if (rest.endsWith(' next')) this.naming = rest.slice(0, -' next'.length);
                else if (rest) this.emit('named', rest);
                return;
            case 'edited': {
                const gap = rest.indexOf(' ');
                if (gap > 0) this.emit('edited', rest.slice(0, gap), rest.slice(gap + 1));
                return;
            }
            case 'transport': {
                // `transport <node> <status> frame=<n>` answers a `transport`
                // request, and is said to every client when a transport moves,
                // seeks or changes tempo. Either way it is the truth of that
                // moment, so it is told to listeners too; it belongs to no
                // other request's answer.
                if (this.peekWaiting()?.line.startsWith('transport')) this.peekWaiting()!.lines.push(said);
                const gap = rest.indexOf(' ');
                if (gap > 0) this.emit('transport', rest.slice(0, gap), rest);
                return;
            }
            case 'next':
                // What plays after this patch, said to everyone when it changes; also the answer to `next` alone.
                if (this.peekWaiting()?.line === 'next') this.peekWaiting()!.lines.push(said);
                this.emit('next', rest);
                return;
            case 'cue':
                if (this.peekWaiting()?.line === 'cue') this.peekWaiting()!.lines.push(said);
                this.emit('cue', rest);
                return;
            case 'link':
            case 'clock':
                // Also the answer to such a request: kept for it.
                if (this.peekWaiting()?.line.startsWith(head)) this.peekWaiting()!.lines.push(said);
                this.emit(head, rest);
                return;
            case 'left-out': {
                const [file, why] = words(rest);
                if (file) this.leftOut.push({ file: unquoteText(file), why: why ? unquoteText(why) : '' });
                return;
            }
            case 'found': {
                const [file, ...kinds] = words(rest);
                const said = () => this.emit('found', unquoteText(file ?? ''), kinds);
                if (this.autoLoad) void this.load().then(said);
                else said();
                return;
            }
            case 'scanned': {
                const leftOut = this.leftOut;
                this.leftOut = [];
                if (rest.startsWith('failed')) {
                    this.emit('scanned', { ok: false, kinds: 0, probed: 0, known: 0, leftOut, failed: unquoteText(rest.slice('failed'.length).trim()) });
                    return;
                }
                const count = (key: string) => Number(new RegExp(`(?:^| )${key}=(\\d+)`).exec(rest)?.[1] ?? 0);
                // The kinds found are read before anyone hears it is done.
                const said = () => this.emit('scanned', { ok: true, kinds: count('kinds'), probed: count('probed'), known: count('known'), leftOut });
                if (this.autoLoad) void this.load().then(said);
                else said();
                return;
            }
            case 'sounds':
                this.emit('soundsRead');
                return;
            case 'sounded': {
                const [node, file = '', key = ''] = words(rest);
                if (node) this.emit('sounded', node, unquoteText(file), unquoteText(key));
                return;
            }
            case 'exposed':
            case 'hidden':
            case 'learned':
                this.emit('ports', head, rest);
                // The plugin kind has a port more or less: read the kinds again.
                if (this.autoLoad) void this.load();
                return;
            case 'unlearned':
                if (rest) this.emit('unlearned', rest);
                return;
            case 'kept':
                // Answers a `keep` whose bytes are there already, and is said to everyone once sent ones are.
                if (rest && this.peekWaiting()?.line.startsWith(`keep ${rest} `)) this.peekWaiting()!.lines.push(said);
                if (rest) {
                    const [hash, from] = rest.split(' ');
                    this.emit('kept', hash, from);
                }
                return;
            case 'here': {
                // Said to everyone else when a client shows itself, and in answer to `who`.
                if (this.peekWaiting()?.line === 'who') this.peekWaiting()!.lines.push(said);
                const gap = rest.indexOf(' ');
                if (gap > 0) this.emit('here', rest.slice(0, gap), rest.slice(gap + 1));
                return;
            }
            case 'gone':
                if (rest) this.emit('gone', rest);
                return;
            case 'live': {
                // The answer to `live <node> on|off`, and `jobs` lists each latched node (`live <node>`);
                // said to every client too when a latch changes.
                const first = this.peekWaiting()?.line;
                if (first === 'jobs' || first?.startsWith('live ')) this.peekWaiting()!.lines.push(said);
                const [node, state] = rest.split(' ');
                if (node && (state === 'on' || state === 'off')) this.emit('live', node, state === 'on');
                return;
            }
            case 'job': {
                const heard = parseJobNews(rest);
                if (heard) this.emit('job', heard.node, heard.news);
                return;
            }
            case 'render':
            case 'rendered': {
                const heard = parseRenderNews(head, rest);
                if (heard) this.emit('render', heard.id, heard.news);
                return;
            }
            default:
                if (ANSWER_HEADS.has(head)) this.peekWaiting()?.lines.push(said);
                // Anything else is a line this client does not know yet: ignored,
                // as the canvas does, so a newer engine does not break it.
        }
    }

    private attachToSync(said: ServerLine): void {
        const first = this.peekWaiting();
        if (first && /^(layout )?sync$/.test(first.line)) first.lines.push(said);
    }

    /** Say one request and wait for its answer. */
    request(line: string): Promise<CoreAnswer> {
        return this.ask(line);
    }

    /**
     * {@link request} on a conversation of its own, for a question that takes
     * the engine long to answer. It answers a client in order, so on this one
     * every edit, every note and Stop asked for meanwhile would wait with it.
     */
    askApart(line: string): Promise<CoreAnswer> {
        return this.apart((session) => session.request(line));
    }

    /** `work` on a conversation of its own with the same engine. */
    private async apart(work: (session: CoreSession) => Promise<CoreAnswer>): Promise<CoreAnswer> {
        const apart = new CoreSession({ url: this.url, word: this.word, socket: this.makeSocket, reconnect: false, autoLoad: false });
        try {
            await apart.connect();
            return await work(apart);
        } catch (error) {
            return { ok: false, lines: [], reasons: [error instanceof Error ? error.message : String(error)], gone: true };
        } finally {
            apart.close();
        }
    }

    /** {@link request}, with `heard` run as the answer arrives, before the lines that follow it. */
    private ask(line: string, heard?: (answer: CoreAnswer) => void): Promise<CoreAnswer> {
        return new Promise((done) => {
            const socket = this.socket;
            if (!socket || socket.readyState !== OPEN || this.status !== 'live') {
                done({ ok: false, lines: [], reasons: ['not connected to the engine'], gone: true, unsent: true });
                return;
            }
            if (line.includes('\n')) {
                done({ ok: false, lines: [], reasons: ['one request is one line'] });
                return;
            }
            this.waiting.push({ line, lines: [], heard, done });
            socket.send(line);
        });
    }

    /**
     * Apply ops (lines of the patch, of the layout with a `layout ` prefix, or of
     * the song beside the patch with a `song ` prefix) as ONE edit. Ops of the
     * patch that follow each other are asked for as one request (`ops <op>;
     * <op>; ...`), which the engine takes all or none and checks once; other
     * lines one after another. When the engine refuses a request, those before
     * it are taken back, so a refused edit leaves the patch as it was. The answer's undo lines are prefixed the same
     * way and ordered last first, ready to be asked for as an edit of their own.
     * When the connection goes away part way, nothing can be taken back: the
     * answer is `unknown`, with the undo lines of what the engine said it took.
     * The same when the taking back itself is refused or goes unanswered.
     *
     * `taken` runs for each line the engine takes, the moment its answer is
     * heard, with the lines that undo it: the patch then holds that request and
     * nothing told after it. A line that takes one back when the edit is
     * refused is taken too, with no lines to undo it.
     *
     * With `together`, every line is sent at once and the answers are read in
     * order after: the engine hears requests that wait before it runs its next
     * block, so the lines land between the same two blocks, and a job sees one
     * change of its inputs. A refusal still takes back every
     * line that was taken, those after the refused one too.
     *
     * With `ahead`, requests are asked for while fewer lines than that wait for
     * an answer: the lines still land one after another, in order, but an edit
     * of many lines does not wait a round trip for each. The engine in a page makes each edit on the audio thread, so
     * few ahead keeps few between two blocks (`EDIT_LINES_AHEAD` in protocol.ts). A
     * refusal is as with `together`: what was asked for after the refused
     * line is read, and taken back with the rest.
     */
    async edit(lines: readonly string[], taken?: (line: string, undo: string[]) => void, options: EditOptions = {}): Promise<CoreEditResult> {
        this.edits++;
        try {
            return await this.editLines(lines, taken, options);
        } finally {
            if (--this.edits === 0) this.emit('settled');
        }
    }

    /**
     * Read the patch, write lines for it and {@link edit}, with no other such
     * work of this page in between: an edit is many lines, and one written for
     * a patch that another edit is half way through changing is refused, or
     * leaves two halves. At once when nobody has the turn, else in order.
     */
    inTurn<T>(work: () => Promise<T>): Promise<T> {
        const done = this.turn ? this.turn.then(work) : work();
        const over = done.then(() => {}, () => {}).then(() => {
            if (this.turn === over) this.turn = null;
        });
        this.turn = over;
        return done;
    }

    /**
     * Until every edit that holds goes on, the engine plays what it played
     * before the first of them, so an edit is heard whole. What it gives back
     * lets go, once, and answers why the patch cannot be played as it is now:
     * nothing when it can, or when an engine knows no `hold`.
     */
    private hold(): () => Promise<string[]> {
        if (this.holds++ === 0) this.held = this.ask('hold');
        let holding = true;
        return async () => {
            if (!holding) return [];
            holding = false;
            if (--this.holds > 0) return [];
            const { held } = this;
            const went = await this.ask('go');
            return went.ok || went.gone || !(await held)?.ok ? [] : went.reasons.length ? went.reasons : ['the engine cannot play the edit'];
        };
    }

    private async editLines(lines: readonly string[], taken: ((line: string, undo: string[]) => void) | undefined, options: EditOptions): Promise<CoreEditResult> {
        for (const line of lines) {
            // An op of the layout or of the song is answered, and taken back, like one of the patch.
            if (!isWholeEditLine(line) && !isOpLine(line.slice(prefixOf(line).length))) return { ok: false, undo: [], reasons: [`not an op: ${line}`] };
        }
        const requests = editRequests(lines);
        // One request is heard whole as it is.
        const go = requests.length > 1 ? this.hold() : async () => [];
        try {
            return await this.askAll(requests, taken, options, go);
        } finally {
            void go();
        }
    }

    private async askAll(requests: readonly string[][], taken: ((line: string, undo: string[]) => void) | undefined, options: EditOptions, go: () => Promise<string[]>): Promise<CoreEditResult> {
        // What the engine took, first to last, each with the lines that take it back.
        const steps: Step[] = [];
        const undoOf = (of: readonly Step[]) => of.slice().reverse().flatMap((step) => step.undo);
        const linesOf = (of: readonly Step[]) => of.flatMap((step) => step.lines);
        const refused = async (reasons: string[], gone?: boolean): Promise<CoreEditResult> => {
            if (gone) return { ok: false, undo: [], reasons, gone };
            const { left, gone: lost } = await this.takeBack(steps, taken);
            if (!left.length) return { ok: false, undo: [], reasons };
            // The taking back did not finish: what is left of the edit stays in the patch.
            return {
                ok: false,
                undo: undoOf(left),
                reasons: [...reasons, 'what was already taken could not all be taken back'],
                gone: lost,
                unknown: true,
                took: linesOf(left),
            };
        };
        // Asked for, and gone before the answer: what was taken stays taken.
        const away = (reasons: string[]): CoreEditResult => ({ ok: false, undo: undoOf(steps), reasons: [...reasons, 'the connection to the engine went away while the edit was being asked for'], gone: true, unknown: true, took: linesOf(steps) });
        const whyNot = (at: number, answer: CoreAnswer) => (answer.reasons.length ? answer.reasons : [`the engine refused: ${requests[at]!.join('; ')}`]);
        // How many lines may be asked for and not yet answered: those of one request, each waiting for the one before.
        const ahead = options.together ? Infinity : Math.max(1, Math.floor(options.ahead ?? 1));
        const sent: Promise<CoreAnswer>[] = [];
        let open = 0;
        const askOn = () => {
            while (sent.length < requests.length && open < ahead) {
                const request = requests[sent.length]!;
                open += request.length;
                sent.push(this.askEdit(request, taken));
            }
        };
        askOn();
        for (const [at, request] of requests.entries()) {
            const answer = await sent[at]!;
            open -= request.length;
            if (!answer.ok && !answer.gone) {
                // The lines asked for after it were heard too: what of them was taken is taken back with the rest.
                let lost: CoreAnswer | null = null;
                for (let later = at + 1; later < sent.length; later++) {
                    const heard = await sent[later]!;
                    if (heard.ok) steps.push({ lines: requests[later]!, undo: undoLines(requests[later]!, heard) });
                    else if (heard.gone) lost ??= heard;
                }
                // Gone while they were read: nothing can be taken back, and a line asked for and not answered may have been taken.
                if (lost && (steps.length || !lost.unsent)) return away(whyNot(at, answer));
                return refused(whyNot(at, answer), lost ? true : undefined);
            }
            if (answer.gone && (steps.length || !answer.unsent)) return away([]);
            if (!answer.ok) return refused(whyNot(at, answer), answer.gone);
            // The engine says them in the order to ask for them.
            steps.push({ lines: request, undo: undoLines(request, answer) });
            askOn();
        }
        const why = await go();
        return why.length ? refused(why) : { ok: true, undo: undoOf(steps), reasons: [] };
    }

    /** Whether an op is the word of an edit under way: one of its lines, or what the engine makes of a `group` or `ungroup`. */
    private isEcho(line: string): boolean {
        return this.editing.has(line) || [...this.editing.keys()].some((asked) => /^(un)?group /.test(asked));
    }

    /** Ask for one request of an edit: a line, or ops of the patch that the engine takes all or none, checked once. */
    private askEdit(lines: readonly string[], taken?: (line: string, undo: string[]) => void): Promise<CoreAnswer> {
        // Until it is answered, the engine's `op` for each of these lines is the echo of this edit.
        const asked = lines.map((line) => line.trim());
        for (const line of asked) this.editing.set(line, (this.editing.get(line) ?? 0) + 1);
        const answer = this.ask(lines.length > 1 ? `ops ${asked.join('; ')}` : lines[0]!, (heard) => {
            if (!heard.ok || !taken) return;
            const undo = undoLines(lines, heard);
            // Of several, how many are whose: said first op first, where the lines are those of the last op first.
            const counts = lines.length > 1 ? (heard.lines.find((l) => l.head === 'undos')?.rest.split(' ').map(Number) ?? []) : [undo.length];
            let end = undo.length;
            for (const [at, line] of lines.entries()) {
                const from = end - (counts[at] ?? 0);
                taken(line, undo.slice(from, end));
                end = from;
            }
        });
        void answer.then(() => this.answered(asked));
        return answer;
    }

    private answered(asked: readonly string[]): void {
        for (const line of asked) {
            const left = (this.editing.get(line) ?? 1) - 1;
            if (left > 0) this.editing.set(line, left);
            else this.editing.delete(line);
        }
    }

    /**
     * Ask for song ops (without `song ` in front) as ONE request: `song ops
     * <op>; <op>; ...`, all of them or none, checked and played once (one op
     * goes as `song <op>`). At most one group of `songOpGroups` (protocol.ts):
     * the engine refuses more, and says which op it refused. The answer's
     * undo lines take back them all, last first, each with `song ` in front.
     *
     * `taken` runs for each op, the moment the answer is heard, with the line
     * that undoes it (`song <op>`), as {@link edit} runs it: when the engine
     * said one undo line an op, as it does for a song, which has no wires.
     */
    async songOps(ops: readonly string[], taken?: (line: string, undo: string[]) => void): Promise<CoreEditResult> {
        if (!ops.length) return { ok: true, undo: [], reasons: [] };
        if (ops.some((op) => !isOpLine(op))) return { ok: false, undo: [], reasons: [`not an op: ${ops.find((op) => !isOpLine(op))}`] };
        const undoOf = (answer: CoreAnswer) => answer.lines.filter((l) => l.head === 'undo').map((l) => `song ${l.rest}`);
        const asked = ops.map((op) => `song ${op.trim()}`);
        for (const line of asked) this.editing.set(line, (this.editing.get(line) ?? 0) + 1);
        const answer = await this.ask(songOpsRequest(ops), (heard) => {
            if (!heard.ok || !taken) return;
            const undo = undoOf(heard);
            const each = undo.length === ops.length;
            ops.forEach((op, at) => taken(`song ${op}`, each ? [undo[ops.length - 1 - at]!] : []));
        });
        this.answered(asked);
        if (answer.gone && !answer.unsent) return { ok: false, undo: [], reasons: ['the connection to the engine went away while the song ops were being asked for'], gone: true, unknown: true, took: [] };
        if (!answer.ok) return { ok: false, undo: [], reasons: answer.reasons.length ? answer.reasons : ['the engine refused the song ops'], gone: answer.gone };
        return { ok: true, undo: undoOf(answer), reasons: [] };
    }

    /**
     * Ops of the song in as many requests as `groups`, heard as one change,
     * and with them what `beside` asks for.
     */
    async songAtOnce(groups: ReadonlyArray<readonly string[]>, beside: () => void): Promise<CoreEditResult> {
        const go = this.hold();
        const asked = groups.map((ops) => this.songOps(ops));
        beside();
        void go();
        const answers = await Promise.all(asked);
        return answers.find((answer) => !answer.ok) ?? { ok: true, undo: answers.reverse().flatMap(({ undo }) => undo), reasons: [] };
    }

    /**
     * Take steps back, last first. Answers the steps still in the patch: none
     * when all went back, and from the first request the engine refused or never
     * answered on, that step (with the undo lines not yet asked for) and those
     * before it.
     */
    private async takeBack(steps: readonly Step[], taken?: (line: string, undo: string[]) => void): Promise<{ left: Step[]; gone?: boolean }> {
        for (let at = steps.length - 1; at >= 0; at--) {
            const step = steps[at]!;
            let done = 0;
            for (const request of editRequests(step.undo)) {
                const answer = await this.askEdit(request, taken && ((line) => taken(line, [])));
                if (!answer.ok) return { left: [...steps.slice(0, at), { lines: step.lines, undo: step.undo.slice(done) }], gone: answer.gone };
                done += request.length;
            }
        }
        return { left: [] };
    }

    /**
     * Read the kinds, the patch and the layout, and emit `loaded`. Each document
     * is installed the moment its answer is heard: an `op` or `layout` line the
     * engine says after that answer (another canvas editing while the rest of
     * the load is in flight) then lands on the new document, not on the old one
     * the snapshot is about to replace.
     */
    async load(): Promise<CoreSnapshot | null> {
        const [kinds, patch, layout] = await Promise.all([
            this.ask('kinds', (answer) => {
                if (answer.ok) this.heardKinds(answer);
            }),
            this.ask('patch', (answer) => {
                this.patch = docFromLines(answer.lines.filter((l) => l.head === 'is').map((l) => l.rest));
            }),
            this.ask('layout', (answer) => {
                this.layout = answer.ok ? docFromLines(answer.lines.filter((l) => l.head === 'at').map((l) => l.rest)) : emptyDoc();
            }),
        ]);
        if (kinds.gone || patch.gone || layout.gone) return null;
        // The kinds were installed as their answer was heard; refused, there are none.
        if (!kinds.ok) this.kinds = new Map();
        const snapshot: CoreSnapshot = { kinds: this.kinds, patch: this.patch, layout: this.layout };
        if (!layout.ok) snapshot.layoutProblem = layout.reasons.join('; ') || 'the layout cannot be read';
        this.snapshots++;
        this.emit('loaded', snapshot);
        return snapshot;
    }

    /**
     * Read the song beside the patch (`song`) and keep it as {@link song}. A
     * `song` line said after the answer lands on the new document. `null`
     * when the engine refused (the file cannot be read) or the connection went.
     */
    async loadSong(): Promise<CoreDoc | null> {
        let read: CoreDoc | null = null;
        const answer = await this.ask('song', (heard) => {
            if (!heard.ok) return;
            read = docFromLines(heard.lines.filter((l) => l.head === 'at').map((l) => l.rest));
            this.song = read;
            this.songCurrent = true;
            this.emit('songRead');
        });
        return answer.ok ? read : null;
    }

    /** Read the kinds again by themselves, and say so (`kinds`). */
    async loadKinds(): Promise<Map<string, Kind> | null> {
        const answer = await this.ask('kinds', (heard) => {
            if (heard.ok) this.heardKinds(heard);
        });
        if (!answer.ok) return null;
        const kinds = this.kinds;
        this.emit('kinds', kinds);
        return kinds;
    }

    /** Count something told of a kind, and keep it beside the request it may answer. */
    private tell(what: string, text: string): void {
        const at = this.toldAt.get(what) ?? { total: 0, own: 0 };
        at.total++;
        this.toldAt.set(what, at);
        const next = this.peekWaiting();
        if (next) (next.told ??= []).push({ what, text });
    }

    /**
     * A request this session asked for was taken: what the engine told of a
     * kind for it, between the answer before and this one, is this session's
     * own. A line asked inside a kind is told once as itself (compared as an
     * op, however written); a port, or a group made, as `kinds changed`.
     * Anything else told meanwhile is someone else's.
     */
    private ownTold(request: Waiting): void {
        if (!request.told?.length) return;
        const own = (what: string, matches: (text: string) => boolean) => {
            const found = request.told!.find((t) => t.what === what && matches(t.text));
            if (!found) return;
            request.told!.splice(request.told!.indexOf(found), 1);
            const at = this.toldAt.get(what);
            if (at) at.own++;
        };
        const group = /^group (\S+) /.exec(request.line);
        if (group) return own(`ports ${group[1]}`, () => true);
        const inside = /^inside (\S+) (.*)$/.exec(request.line);
        if (!inside) return;
        const [, kind, rest] = inside as unknown as [string, string, string];
        if (rest.startsWith('layout ')) return;
        if (/^(in|out|remove) /.test(rest)) return own(`ports ${kind}`, () => true);
        const asked = safeOp(rest);
        if (asked) own(`inside ${kind}`, (text) => {
            const told = safeOp(text);
            return told !== null && printOp(told) === printOp(asked);
        });
    }

    /** The kinds, installed the moment their answer is heard, with what had been told of them by then. */
    private heardKinds(answer: CoreAnswer): void {
        const kinds = new Map<string, Kind>();
        for (const line of answer.lines) {
            if (line.head !== 'kind') continue;
            const kind = parseKind(line.rest);
            if (kind) kinds.set(kind.id, kind);
        }
        this.kinds = kinds;
        this.kindsHeard = { at: new Map([...this.toldAt].map(([what, at]) => [what, { ...at }])), all: this.toldToAll, kindsAll: this.kindsToldToAll };
        this.emit('kindsRead', kinds);
    }

    /**
     * How much was told of `what` (`inside <kind>` or `ports <kind>`): in
     * all, and not as this session's own edit. Numbers that only grow: an
     * undo compares them to know whether what it reads now is what it left,
     * and whether anyone else changed it since.
     */
    toldOf(what: string): Told {
        return this.countOf(this.toldAt.get(what), this.toldToAll, this.kindsToldToAll, what);
    }

    /**
     * {@link toldOf} as the kinds or the inside held now show `what`: the
     * inside of a kind is kept current once read; the kinds are as they were
     * when last heard. Undefined when not read, and for an inside told of
     * just now by a request that has no answer yet: whose that was, nobody
     * can say before (see {@link ownTold}).
     */
    readUpTo(what: string): Told | undefined {
        if (what.startsWith('inside ')) {
            const open = this.peekWaiting()?.told?.some((t) => t.what === what);
            return this.insides.has(what.slice('inside '.length)) && !open ? this.toldOf(what) : undefined;
        }
        const heard = this.kindsHeard;
        if (!heard) return undefined;
        return this.countOf(heard.at.get(what), heard.all, heard.kindsAll, what);
    }

    private countOf(at: { total: number; own: number } | undefined, all: number, kindsAll: number, what: string): Told {
        const toAll = all + (what.startsWith('ports ') ? kindsAll : 0);
        const total = (at?.total ?? 0) + toAll;
        return { total, others: total - (at?.own ?? 0) };
    }

    /**
     * Read the patch inside a kind made of a patch and its layout
     * (`inside <kind>`, `inside <kind> layout`), and keep it current from
     * then on. Null when the engine refused (no such kind).
     */
    async readInside(kind: string): Promise<CoreInside | null> {
        const [a, b] = await Promise.all([
            this.ask(`inside ${kind}`, (answer) => {
                // Kept from now on, so an `inside` event said after this answer lands on it.
                if (answer.ok) this.arriving.set(kind, docFromLines(answer.lines.filter((l) => l.head === 'is').map((l) => l.rest)));
            }),
            this.ask(`inside ${kind} layout`, (answer) => {
                const patch = this.arriving.get(kind);
                this.arriving.delete(kind);
                // Shown once both are heard: with no places yet, an edit would write them all anew.
                if (answer.ok && patch) this.insides.set(kind, { patch, layout: docFromLines(answer.lines.filter((l) => l.head === 'at').map((l) => l.rest)) });
            }),
        ]);
        if (!a.ok || !b.ok) return null;
        const inside = this.insides.get(kind) ?? null;
        if (inside) this.emit('insideRead', kind);
        return inside;
    }

    /** Watch an output (`node.port`): `value` events follow whenever it changes, at most 30 Hz. */
    async watch(ref: string): Promise<CoreAnswer> {
        this.watched.add(ref);
        const answer = await this.request(`watch ${ref}`);
        if (!answer.ok && !answer.gone) this.watched.delete(ref);
        return answer;
    }

    /**
     * The samples a sound output carried from the frame `since` on, without a
     * gap: ask a few times a second, each time from where the last ones ended.
     * It keeps two seconds, so later ones than asked for mean that some are lost.
     */
    async tap(ref: string, since?: number): Promise<CorePiece | null> {
        const answer = await this.request(since === undefined ? `tap ${ref}` : `tap ${ref} ${since}`);
        const line = answer.lines.find((l) => l.head === 'tap');
        return answer.ok && line ? parsePiece(line.rest) : null;
    }

    /** Give sound to a stream input nothing is wired into: 32-bit floats in base64, at the rate it answers, or `stop` to let go of what waits. Null when it takes none. */
    async pour(ref: string, sound = ''): Promise<{ rate: number; waits: number } | null> {
        const answer = await this.request(`pour ${ref} ${sound}`.trimEnd());
        const [, rate, waits] = answer.lines.find((l) => l.head === 'pour')?.rest.split(' ') ?? [];
        return answer.ok && rate ? { rate: Number(rate), waits: Number(waits) } : null;
    }

    /** What a speaker played last, a minute of it: all, or what came since the frame the last answer ended at. */
    async past(speaker: string, since?: number): Promise<HeardPart | null> {
        const answer = await this.request(since === undefined ? `past ${speaker}` : `past ${speaker} ${since}`);
        const line = answer.lines.find((l) => l.head === 'past');
        return answer.ok && line ? parseHeard(line.rest) : null;
    }

    /** Keep a stretch of what a speaker played as a sound beside the patch; `null` when it is no longer there, or nothing was heard. */
    async keepPast(speaker: string, what: HeardWhat): Promise<KeptPast | null> {
        // Its file may be there before the answer is read.
        const made = new Map<number, KeptPast>();
        let look: () => void = () => {};
        const off = this.on('recorded', (_node, constant, seconds, past, ended) => {
            if (past === undefined) return;
            made.set(past, { constant, seconds, ended });
            look();
        });
        try {
            const words = what === 'phrase' ? what : 'bars' in what ? `bars ${what.bars}` : `${Math.round(what.from)} ${Math.round(what.to)}`;
            const answer = await this.request(`past ${speaker} keep ${words}`);
            const number = Number(answer.lines.find((l) => l.head === 'keeping')?.rest);
            if (!answer.ok || !Number.isFinite(number)) return null;
            return await new Promise<KeptPast | null>((resolve) => {
                look = () => {
                    const kept = made.get(number);
                    if (kept) resolve(kept);
                };
                look();
                setTimeout(() => resolve(null), KEPT_WITHIN);
            });
        } finally {
            off();
        }
    }

    /** Stop watching an output. */
    async unwatch(ref: string): Promise<CoreAnswer> {
        this.watched.delete(ref);
        this.values.delete(ref);
        return this.request(`unwatch ${ref}`);
    }

    /** The device the patch plays on, or `null` when it is served without one. */
    async audio(): Promise<CoreAudio | null> {
        return audioOf(await this.request('audio'));
    }

    /**
     * The sound devices of the engine's computer (`devices`): the outputs a
     * patch can play on and the inputs it can hear, the one in use marked.
     * `null` when the engine did not answer.
     */
    async devices(): Promise<{ outputs: CoreDevice[]; inputs: CoreDevice[] } | null> {
        const answer = await this.request('devices');
        if (!answer.ok) return null;
        const outputs: CoreDevice[] = [];
        const inputs: CoreDevice[] = [];
        for (const line of answer.lines) {
            const device = line.head === 'output' || line.head === 'input' ? parseDeviceLine(line.rest) : null;
            if (device) (line.head === 'output' ? outputs : inputs).push(device);
        }
        return { outputs, inputs };
    }

    /**
     * The sources of live video on the engine's computer (`videos`): webcams
     * and what other programs send, by name, or why nobody can look (`away`).
     * The first ask begins to look, so its answer may be empty; `videosChanged`
     * says when there is more. `null` when the engine did not answer.
     */
    async videos(): Promise<{ names: string[]; away: string | null } | null> {
        const answer = await this.request('videos');
        if (!answer.ok) return null;
        const away = answer.lines.find((line) => line.head === 'videos' && line.rest.startsWith('away'));
        return {
            names: answer.lines.filter((line) => line.head === 'video').map((line) => line.rest),
            away: away ? away.rest.slice('away'.length).trim() : null,
        };
    }

    /**
     * Move the running patch to another output (`device`), input (`input`,
     * `off` for none), sample rate (`rate`, in Hz) or latency (`latency`, in
     * ms). The engine opens the new one before letting the old one go, so a
     * refusal changes nothing; the answer is the `audio` lines once it plays
     * there.
     */
    async changeAudio(
        what: 'device' | 'input' | 'rate' | 'latency',
        value: string | number,
    ): Promise<{ audio: CoreAudio | null; input: CoreInput | null; answer: CoreAnswer }> {
        const text = typeof value === 'number' ? String(value) : quoteDevice(value);
        const answer = await this.request(`audio ${what} ${text}`);
        const input = answer.lines.find((l) => l.head === 'input');
        return { audio: audioOf(answer), input: answer.ok && input ? parseInputLine(input.rest) : null, answer };
    }

    /**
     * Play the `audio.out` node `node` on an output of its own, named as
     * `devices` listed it, or on the main output again with `null`. Not an
     * edit: where a node plays is this computer's, kept by the engine. The
     * answer is the `audio` lines, the `route` lines among them.
     */
    async route(node: string, device: string | null): Promise<CoreAnswer> {
        return this.request(device === null ? `audio route ${node}` : `audio route ${node} ${quoteDevice(device)}`);
    }

    /** How loud the patch is on its card, from 0 to 1. The engine keeps it for each card of this computer. */
    async level(level: number): Promise<{ audio: CoreAudio | null; answer: CoreAnswer }> {
        const answer = await this.request(`audio level ${level.toFixed(2)}`);
        return { audio: audioOf(answer), answer };
    }

    /** Give the card silence while the patch runs on, or the patch again. */
    async mute(muted: boolean): Promise<{ audio: CoreAudio | null; answer: CoreAnswer }> {
        const answer = await this.request(muted ? 'audio mute' : 'audio unmute');
        return { audio: audioOf(answer), answer };
    }

    /**
     * Play into a `keys.in` or `midi.in` node. Not an op: nothing is written,
     * nothing goes into undo. Sent without waiting on earlier requests' answers
     * being read, but the answer still comes in order.
     */
    note(line: string): Promise<CoreAnswer> {
        this.emit('noted', line);
        return this.request(line);
    }

    /**
     * A `transport` request: with no verb, the status of each transport (or
     * the one named); `play`, `pause`, `stop` and `seek <beats>` act at the
     * next block and are not edits. Tempo, meter and loop are ops: set the
     * transport's inputs through the edit path instead, so they are undone.
     */
    transport(words: string, node?: string): Promise<CoreAnswer> {
        return this.request(['transport', node, words].filter(Boolean).join(' '));
    }

    /** Have tracks come in or go out on a beat, in place of what waited: `16 beat.mute=0`, or `off`. */
    cue(words = ''): Promise<CoreAnswer> {
        return this.request(`cue ${words}`.trim());
    }

    /**
     * Give a trigger to an event input (`node.port`), carrying `value` (1 when
     * not said), on the first frame of the engine's next block, beside whatever
     * is wired into it. Not an op: nothing is written or kept for undo.
     */
    fire(ref: string, value?: number): Promise<CoreAnswer> {
        if (value !== undefined && !Number.isFinite(value)) {
            return Promise.resolve({ ok: false, lines: [], reasons: ['a trigger carries a finite number'] });
        }
        return this.request(value === undefined ? `fire ${ref}` : `fire ${ref} ${value}`);
    }

    /** `time`: the frame heard now, the frames made and the rate. */
    async time(): Promise<CoreTime | null> {
        const answer = await this.request('time');
        const line = answer.lines.find((l) => l.head === 'time');
        return answer.ok && line ? parseTimeLine(line.rest) : null;
    }

    /**
     * The blobs the patch, or its song, names whose bytes are not here, or `null` when the
     * engine did not answer (the connection went away, or it refused): an
     * unanswered check says nothing about what is missing.
     */
    async missingBlobs(): Promise<MissingBlob[] | null> {
        const answer = await this.request('missing');
        if (!answer.ok) return null;
        return answer.lines
            .filter((l) => l.head === 'missing')
            .map((l) => parseMissingLine(l.rest))
            .filter((m): m is MissingBlob => m !== null)
            .map((m) => whereNamed(m, this.patch, this.song));
    }

    /**
     * Hand the engine the bytes of a blob the patch lacks, in order. Only bytes
     * the patch names and lacks are taken, so set the input first. Resolves
     * with the first refusal, or ok once the last piece is taken. A large one
     * goes on a conversation of its own ({@link askApart}): its last piece is
     * answered once the file is written.
     */
    sendBlob(hash: string, bytes: Uint8Array, progress?: (sent: number) => void): Promise<CoreAnswer> {
        if (bytes.length <= LARGE_BLOB) return this.sendPieces(hash, bytes, progress);
        return this.apart((session) => session.sendPieces(hash, bytes, progress));
    }

    private async sendPieces(hash: string, bytes: Uint8Array, progress?: (sent: number) => void): Promise<CoreAnswer> {
        let last: CoreAnswer = { ok: true, lines: [], reasons: [] };
        let sent = 0;
        for (const line of blobLines(hash, bytes)) {
            last = await this.request(line);
            if (!last.ok) return last;
            sent = Math.min(bytes.length, sent + BLOB_PIECE);
            progress?.(sent);
        }
        return last;
    }

    /**
     * The project's library (`blobs`): every blob the patch or its song names,
     * wherever its bytes lie, and every file beside the patch. `null` when the
     * engine did not answer.
     */
    async blobs(): Promise<StoredBlob[] | null> {
        const answer = await this.request('blobs');
        if (!answer.ok) return null;
        return answer.lines
            .filter((l) => l.head === 'stored')
            .map((l) => parseStoredLine(l.rest))
            .filter((b): b is StoredBlob => b !== null);
    }

    /**
     * Keep bytes beside the patch although no input names them (`keep`, then
     * `blob` pieces): a sample added to the library. Bytes that are there
     * already are not sent. Resolves with the first refusal, or ok once kept.
     */
    keepBlob(hash: string, bytes: Uint8Array, progress?: (sent: number) => void): Promise<CoreAnswer> {
        if (bytes.length <= LARGE_BLOB) return this.keepPieces(hash, bytes, progress);
        return this.apart((session) => session.keepPieces(hash, bytes, progress));
    }

    private async keepPieces(hash: string, bytes: Uint8Array, progress?: (sent: number) => void): Promise<CoreAnswer> {
        const asked = await this.request(`keep ${hash} ${bytes.length}`);
        // Only a `kept` of this hash says its bytes are there: another's is someone else's upload.
        if (!asked.ok || asked.lines.some((l) => l.head === 'kept' && l.rest.trim() === hash)) return asked;
        return this.sendPieces(hash, bytes, progress);
    }

    /**
     * The MIDI inputs of the computer the engine has open (`notes`), by the
     * number `device` takes and their names. `null` when it did not answer.
     */
    async midiInputs(): Promise<Array<{ n: number; name: string }> | null> {
        const answer = await this.request('notes');
        if (!answer.ok) return null;
        const inputs: Array<{ n: number; name: string }> = [];
        for (const line of answer.lines) {
            const found = line.head === 'midi' ? /^(\d+) (.*)$/.exec(line.rest) : null;
            const name = found ? unquoteText(found[2]!) : '';
            // An input there that could not be opened keeps its number, and is no input to choose.
            if (found && name !== '(not open)') inputs.push({ n: Number(found[1]), name });
        }
        return inputs;
    }

    /** Each node of a plugin kind and how it runs (`plugins`), and the patch's latency in frames. */
    async plugins(): Promise<{ plugins: CorePlugin[]; latency: number } | null> {
        const answer = await this.request('plugins');
        if (!answer.ok) return null;
        const plugins = answer.lines
            .filter((l) => l.head === 'plugin')
            .map((l) => parsePluginLine(l.rest))
            .filter((p): p is CorePlugin => p !== null);
        const latency = Number(answer.lines.find((l) => l.head === 'latency')?.rest) || 0;
        return { plugins, latency };
    }

    /**
     * Look for plugins on the engine's computer (`scan`), probing again a file
     * that was left out (`retry` its path) or every one (`'all'`). Resolves
     * once the engine started; the result comes as a `scanned` event. The files
     * `first` are read before the others, and said by themselves (`found`).
     */
    scan(retry?: string, first: readonly string[] = []): Promise<CoreAnswer> {
        return this.request(retry ? `scan retry ${retry}` : ['scan', ...(first.length ? ['first', ...first.map(quoteText)] : [])].join(' '));
    }

    /** Every sound the plugins there say they have (`sounds`); none when the engine cannot say. */
    async pluginSounds(): Promise<PluginSound[]> {
        const answer = await this.request('sounds');
        return answer.lines.flatMap((line): PluginSound[] => {
            if (line.head !== 'sound') return [];
            const [kind, ...texts] = words(line.rest);
            const [name, about, file, key] = texts.map(unquoteText);
            return kind && name ? [{ kind, name, words: about ?? '', file: file ?? '', key: key ?? '' }] : [];
        });
    }

    /** Have a plugin node load one of its plugin's sounds (`sound`); what the plugin then holds comes as ops. */
    loadSound(node: string, file: string, key: string): Promise<CoreAnswer> {
        return this.request(`sound ${node} ${quoteText(file)} ${quoteText(key)}`);
    }

    /** The add-ons and which are on, and whether one a file needs is added without asking (`addons`). Throws why when the engine refused. */
    async addons(): Promise<{ addons: Addon[]; always: boolean }> {
        const answer = await this.request('addons');
        if (!answer.ok) throw new Error(answer.reasons.join('; '));
        const addons = answer.lines
            .filter((l) => l.head === 'addon')
            .map((l) => parseAddon(l.rest))
            .filter((a): a is Addon => a !== null);
        return { addons, always: answer.lines.some((l) => l.head === 'always' && l.rest === 'yes') };
    }

    /** Every parameter of a plugin node (`params`), or `null` when the engine refused. */
    async params(node: string): Promise<CoreParam[] | null> {
        const answer = await this.request(`params ${node}`);
        if (!answer.ok) return null;
        return answer.lines
            .filter((l) => l.head === 'param')
            .map((l) => /^\S+ (\d+) (\S+) (port|more)$/.exec(l.rest))
            .filter((m): m is RegExpExecArray => m !== null)
            .map((m) => ({ index: Number(m[1]), name: m[2]!, port: m[3] === 'port' }));
    }

    /** The sound input the patch's `audio.in` nodes hear, or `null` when none was given to the engine. */
    async input(): Promise<CoreInput | null> {
        const answer = await this.request('audio');
        const line = answer.lines.find((l) => l.head === 'input');
        return answer.ok && line ? parseInputLine(line.rest) : null;
    }

    /**
     * Show this client to the others on the engine (`here <fields>`): not an
     * edit, nothing is written. The engine takes at most 20 a second and 1024
     * bytes; more is refused and nobody hears it.
     */
    here(fields: string): Promise<CoreAnswer> {
        return this.request(`here ${fields}`);
    }

    /**
     * Who else is on the engine (`who`): this client's number, and what each
     * other client last said of itself. The `here` lines are also said as
     * `here` events. `null` when the engine did not answer.
     */
    async who(): Promise<{ you: string; here: Array<{ client: string; fields: string }> } | null> {
        const answer = await this.request('who');
        if (!answer.ok) return null;
        const you = answer.lines.find((l) => l.head === 'you')?.rest ?? '';
        const here = answer.lines
            .filter((l) => l.head === 'here' && l.rest.includes(' '))
            .map((l) => ({ client: l.rest.slice(0, l.rest.indexOf(' ')), fields: l.rest.slice(l.rest.indexOf(' ') + 1) }));
        return { you, here };
    }

    /** The door this session talks to and its word: what another page on this computer needs to join. */
    door(): { url: string; word: string } {
        return { url: this.url, word: this.word };
    }

    /** Whether the files on disk are what runs (`check`). */
    check(): Promise<CoreAnswer> {
        return this.request('check');
    }
}

function audioOf(answer: CoreAnswer): CoreAudio | null {
    const line = answer.lines.find((l) => l.head === 'audio');
    return answer.ok && line ? parseAudioLine(line.rest) : null;
}

function safeOp(text: string): CoreOp | null {
    try {
        return parseOp(text);
    } catch {
        return null;
    }
}
