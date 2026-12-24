/**
 * The door of the engine in a page: it speaks the lines `oj serve` speaks at
 * its WebSocket door (`core/docs/service.md`, "The engine as a service"), so that
 * `CoreSession` talks to an engine in this page as it talks to one on the
 * computer, over a `MessagePort` instead of a socket. One {@link WebHub}
 * holds the engine; each client that connects gets a door of its own, and
 * what one does is told to all, as a served engine tells it.
 *
 * What `oj-web` answers by itself is passed through (`patch`, `layout`,
 * `check`, `kinds`, ops, `watch`, `tap`, `song`, `transport`, `record`, `time`);
 * and so is what is inside a group (`inside <kind>`, `inside <kind> layout`);
 * `pixels` is answered with the picture in the line, as a served engine
 * answers it, from the bytes `oj-web` holds aside.
 * What a served engine tells every client of an edit (`op`, `layout`,
 * `song`) is told here as the engine takes it, and so is what its transports
 * and its recording do (`transport`, `record`, `took`). `group`, `ungroup`
 * and a change `inside` a group come back from the engine with what to tell
 * and what to keep, and go out as a served engine's do. What it does not do
 * in a page (files, devices, plugins, renders, ...) is refused with a reason,
 * as a served engine refuses what it cannot do, so each part of the
 * interface says so in its own place.
 *
 * Pure: no AudioWorklet, no DOM. The processor drives it; tests drive it in
 * Node with the same engine module.
 */

/** How the door reaches the engine: `WebEngine.say`, or a stand-in in tests. */
export interface Engine {
    say(text: string): string;
    /** Bytes for a `blob:` constant, which the caller checked against the hash: `ok`, or `why` lines and `refused`. */
    give?(hash: string, bytes: Uint8Array): string;
    /** Hand over a sound a node holds, counted from 1, to be kept: `ok`, or `why` lines and `refused`. */
    takeSound?(node: string, number: number): string;
    /** A sound the song plays, decoded off the audio thread: `ok`, or `why` lines and `refused`. */
    giveSound?(hash: string, sound: DecodedSound): string;
    /** The pixels of the picture the last `pixels` request held (`oj_pixels`): good until the next request. */
    pixels?(): Uint8Array;
}

/** What the door knows of the sound for `audio`: the page's, not a device's. */
export interface WebSound {
    rate: number;
    /** Whether the page's audio has started: a browser waits for a person to touch the page. */
    running: boolean;
    latencyMs: number;
    /** Frames played so far. */
    played: number;
}

/** One client's door: what it hears from the client, and how it leaves. */
interface Door {
    hear(text: string): void;
    leave(): void;
}

import { splitOps, type Addon } from '../protocol';
import { insidesText, stampsOf, type Stamped } from './webLog';
import { ELSEWHERE, pixelsAnswer } from './webPixels';
import type { BlobAnswer, BlobContext } from './webBlobs';
import type { MadeSound } from './webMade';
import type { DecodedSound } from './webEngine';
import type { InputDevice, InputNow } from './webInputs';
import { quoteDevice } from '../coreLive';

/** The protocol version, as in `hello oj 1`. */
const VERSION = 1;
/** The heads of an op line, of the patch or (after `layout `) of the layout. */
const OP = /^(node|del|wire|unwire|set|unset|kind) /;
/** How often a watched output is read again and told when it changed, in Hz (as a served engine). */
export const WATCH_HZ = 30;
/** How often what the running patch said (`told`) is passed on, in Hz. */
export const TOLD_HZ = 10;

/** What a project open in another tab answers to an edit. */
export const READ_ONLY = 'read only: this project is open in another tab';

/** What a step back answers while the song records, or a pass it recorded is still open. */
export const RECORDING = 'recording: stop recording first';

/** How a hub keeps its project. */
export interface HubOptions {
    /** The project is open in another tab: every edit is refused. */
    readOnly?: boolean;
    /** The stamped lines of each edit taken, the ops of the song, and the changes of the project's own kinds, to be kept in the project's log. */
    keep?: (stamped: Stamped) => void;
    /** Runs after each edit taken. */
    edited?: () => void;
    /** Runs before an edit of the patch that takes something away (a node deleted, a kind changed). */
    before?: () => void;
    /**
     * Answers the requests about blobs (`blobs`, `keep`, `blob`, `fetch`)
     * away from the audio thread (`webBlobs.ts`), `pixels` of a picture
     * the engine says is `elsewhere` (`webPictures.ts`), `wave`
     * (`webWaves.ts`), and `audio input` (`webInputs.ts`). The client's later
     * requests wait behind the answer.
     */
    aside?: (line: string, context: BlobContext) => Promise<BlobAnswer>;
    /** The patch now names blobs the engine lacks (after an edit that names one, or a step back), or something reads a take of a recorder. */
    lacking?: (hashes: string[]) => void;
    /** The song plays sounds the engine has not been given decoded: they are decoded off the audio thread. */
    sounds?: (hashes: string[]) => void;
    /** Players name songs the engine has not been given: they are read off the audio thread (`webWaves.ts`). */
    songs?: (hashes: string[]) => void;
    /** The sounds that ship with Openjammer. The page brings them itself, so a client is not told they are missing (`soundsComing.ts` says what is on its way). */
    shipped?: ReadonlySet<string>;
    /** The add-ons a page has, and where the person's choice of them is kept, as text (see {@link chosen}). */
    addons?: { all: Addon[]; get(): string; set(text: string): void };
}

/** What the person chose of the add-ons, as `oj` keeps it in a file: `add <id>`, `remove <id>` and `always` lines. */
function chosen(text: string) {
    const lines = text.split('\n').filter(Boolean);
    return {
        lines,
        always: lines.includes('always'),
        on: (addon: Addon) => addon.stays || lines.includes(`add ${addon.id}`) || (addon.start && !lines.includes(`remove ${addon.id}`)),
    };
}

/** The requests about blobs, answered aside: `song sound` reads bytes the project holds. */
const ASIDE = /^(blobs|keep|blob|fetch|song\s+sound)(\s|$)/;

/** What was found in a song, asked of the page's {@link SongReader}. */
export const WAVE = /^wave\s/;

/** The page opens its sound input itself (`webInputs.ts`): which one, as `quoteDevice` wrote it. */
export const INPUT = /^audio\s+input\s+(.+)$/;

/** The hashes of the `missing blob:` (or `missing sound:`, `missing wave:`, `missing take:`) lines of an answer. */
function missingIn(answer: string, what: 'blob' | 'sound' | 'wave' | 'take'): string[] {
    const hashes: string[] = [];
    const head = new RegExp(`^missing ${what}:([0-9a-f]{64})`);
    for (const line of answer.split('\n')) {
        const found = head.exec(line);
        if (found && !hashes.includes(found[1]!)) hashes.push(found[1]!);
    }
    return hashes;
}

/** What the engine lacks (`missing`): the bytes the patch names, the sounds the song plays, and the songs its players play. */
export function lackingOf(engine: Engine): { lacking: string[]; sounds: string[]; songs: string[] } {
    const missing = engine.say('missing');
    return { lacking: missingIn(missing, 'blob'), sounds: missingIn(missing, 'sound'), songs: missingIn(missing, 'wave') };
}

/** An edit that takes something away, in the patch or inside a group, which the version history keeps the project from before. */
const DESTRUCTIVE = /^(inside \S+ )?(del|kind|remove) /;

/** The patch, its layout, its song and the project's own kinds as text the engine loads: its `is`, `at` and `own` lines with their word taken off. */
export function snapshotOf(engine: Engine): { patch: string; layout: string; song: string; own: string } {
    const text = (answer: string, word: string) =>
        answer
            .split('\n')
            .filter((l) => l.startsWith(`${word} `))
            .map((l) => `${l.slice(word.length + 1)}\n`)
            .join('');
    return { patch: text(engine.say('patch'), 'is'), layout: text(engine.say('layout'), 'at'), song: text(engine.say('song'), 'at'), own: text(engine.say('own'), 'own') };
}

/** What the engine's answer to `takes` and `news` says, to tell every client: its lines but the last. */
const NEWS = /^(transport|record|took|song|problem) /;

const isStamp = (line: string) => line.startsWith('stamped ') || line.startsWith('layout stamped ');

/** What a change of groups, or of several ops, says to tell every client, as it is. */
const GROUPED = /^(op|layout|inside|kinds changed|problem) /;

interface Client {
    send(text: string): void;
    close(): void;
    greeted: boolean;
    watches: Map<string, string>;
    /** Requests that came while an answer was made aside, in order. */
    queue: string[];
    busy: boolean;
}

/** Lines of an answer without its last line, `ok` or `refused`. */
function body(answer: string): { lines: string[]; ok: boolean } {
    const lines = answer.split('\n');
    const last = lines.pop();
    return { lines, ok: last === 'ok' };
}

function refusal(...why: string[]): string {
    return [...why.map((w) => `why ${w}`), 'refused'].join('\n');
}

/** An edit holds the sound before it for at most this long: a client that forgot to say `go` does not hold it for good. */
const HELD_AT_MOST_S = 5;

export class WebHub {
    private readonly clients = new Set<Client>();
    /** Held by a client (`audio mute`): the patch runs on and the page hears silence. */
    muted = false;
    /** The clients in the middle of an edit of several lines (`hold`): the sound before it plays on until all of them say `go`. */
    private readonly holding = new Set<Client>();
    /** For how many frames it has been held. */
    private held = 0;
    /** The cameras of the page, by name. */
    private videos: string[] = [];
    /** The sound input the page has open, and those there are. */
    private input: InputNow | null = null;
    private inputs: InputDevice[] = [];
    /** What the song or a player plays and whose file the project does not hold. */
    private readonly lost = new Set<string>();
    private sinceWatch = 0;
    private sinceTold = 0;
    /** Recording, or a pass still to put in the song: what the tracks recorded is asked for. */
    private recording = false;
    /** Recording stopped: what the tracks recorded is asked for until no pass is open. */
    private stopping = false;

    private readonly engine: Engine;
    private readonly word: string;
    private readonly sound: () => WebSound;
    private readonly options: HubOptions;

    /**
     * @param engine the engine, with the patch already loaded and running
     * @param word what a client must greet with: the page makes one up, as a
     *   served engine does, so a stray port cannot talk to it
     * @param sound what `audio` says, read when asked
     * @param options a project open elsewhere (`readOnly`), where the stamps
     *   of each edit go to be kept (`keep`), and what follows an edit (`edited`)
     */
    constructor(engine: Engine, word: string, sound: () => WebSound, options: HubOptions = {}) {
        this.engine = engine;
        this.word = word;
        this.sound = sound;
        this.options = options;
    }

    /** A client connects: `send` carries lines to it, `close` ends its port. */
    connect(send: (text: string) => void, close: () => void): Door {
        const client: Client = { send, close, greeted: false, watches: new Map(), queue: [], busy: false };
        this.clients.add(client);
        return {
            hear: (text) => {
                for (const line of text.split('\n')) this.hear(client, line.replace(/\r$/, ''));
            },
            leave: () => {
                this.clients.delete(client);
                if (this.holding.has(client)) this.go(client);
            },
        };
    }

    /**
     * Time passes: `frames` frames at `rate`. Watched outputs are read again at
     * {@link WATCH_HZ} and told where they changed, and so is what the
     * transports did; what the patch said, and what the tracks recorded, is
     * passed on at {@link TOLD_HZ}.
     */
    tick(frames: number, rate: number): void {
        this.sinceWatch += frames;
        this.sinceTold += frames;
        if (this.holding.size && (this.held += frames) >= rate * HELD_AT_MOST_S) {
            this.holding.clear();
            this.engine.say('go');
        }
        if (this.sinceWatch >= rate / WATCH_HZ) {
            this.sinceWatch = 0;
            this.readWatches();
            // What the transports did, as often as a watched value.
            this.passOn(this.engine.say('news'));
        }
        if (this.sinceTold >= rate / TOLD_HZ) {
            this.sinceTold = 0;
            this.passOnTold();
            if (this.recording) this.collectTakes();
        }
    }

    /** A client's edit is whole, or the client is gone: what it changed is heard once nobody else is in the middle of one. */
    private go(client: Client): void {
        this.holding.delete(client);
        if (!this.holding.size) this.engine.say('go');
    }

    /** Tell every client the news in an answer of the engine. */
    private passOn(answer: string): void {
        const { lines, ok } = body(answer);
        if (!ok) return;
        for (const line of lines) if (NEWS.test(line)) this.tellAll(line);
    }

    /**
     * What the armed tracks recorded: each pass that ended is in the song now,
     * and is told and kept as the ops that put it there, with a `took` line.
     */
    private collectTakes(): boolean {
        const answer = this.engine.say('takes');
        const { lines, ok } = body(answer);
        if (!ok) return false;
        const ops = lines.filter((l) => l.startsWith('song ')).map((l) => l.slice('song '.length));
        if (lines.includes('record off')) this.stopping = true;
        this.passOn(answer);
        if (ops.length) {
            this.options.keep?.({ patch: [], layout: [], song: ops });
            this.options.edited?.();
            if (ops.some((op) => op.includes('blob:'))) this.lookForLacking();
        }
        // A pass of another transport ends in a block after the stop: asked for until it is in the song.
        const pending = lines.some((l) => l.startsWith('pending '));
        if (this.stopping && !pending) this.recording = this.stopping = false;
        if (ops.length) this.landed = true;
        return pending;
    }

    /** Whether a take went into the song since the last snapshot was asked for: that snapshot does not hold it. */
    private landed = false;

    /**
     * Put what the armed tracks recorded into the song now, so a snapshot
     * taken next holds it. `kept` is false for a snapshot no version keeps
     * (a render's): a take that went in is then still in no version.
     */
    settle(kept = true): void {
        this.collectTakes();
        if (kept) this.landed = false;
    }

    /** Whether the song records, or a pass it recorded is still open; what ended goes into the song first. */
    private taking(): boolean {
        const { lines } = body(this.engine.say('record'));
        return lines.some((l) => l.startsWith('record on')) || this.collectTakes();
    }

    /** What the nodes said that the page's other engine runs, for every client. */
    said(lines: readonly string[]): void {
        for (const line of lines) this.tellAll(line);
    }

    private tellAll(line: string): void {
        for (const client of this.clients) if (client.greeted) client.send(line);
    }

    private hear(client: Client, line: string): void {
        if (!line) return;
        if (client.busy || client.queue.length) {
            client.queue.push(line);
            return;
        }
        this.take(client, line);
    }

    /** The requests that waited behind an answer made aside, until one is made aside again. */
    private drain(client: Client): void {
        while (!client.busy && client.queue.length) this.take(client, client.queue.shift()!);
    }

    private take(client: Client, line: string): void {
        if (!client.greeted) {
            if (line.trim() === `hello oj ${VERSION} ${this.word}`) {
                client.greeted = true;
                client.send(`ok oj ${VERSION}`);
            } else {
                client.send('refused');
                this.clients.delete(client);
                client.close();
            }
            return;
        }
        if (line.trim() === 'bye') {
            this.clients.delete(client);
            this.go(client);
            client.close();
            return;
        }
        const request = line.trim();
        // The log keeps one line an edit: one with a carriage return inside could be taken and never kept.
        if (request.includes('\r')) {
            client.send(refusal('a request is one line, with no carriage return inside it'));
            return;
        }
        if (this.options.aside && (ASIDE.test(request) || INPUT.test(request) || WAVE.test(request))) {
            this.answerAside(client, request, this.options.aside);
            return;
        }
        const answer = this.answer(client, request);
        // The other engine of this page holds it (`pictureLink.ts`).
        if (this.options.aside && ELSEWHERE.test(answer)) this.answerAside(client, request, this.options.aside);
        else client.send(answer);
    }

    private answerAside(client: Client, line: string, aside: NonNullable<HubOptions['aside']>): void {
        client.busy = true;
        // What the song and the groups name counts as named: those sounds are listed, fetched and kept as the patch's are.
        const snapshot = ASIDE.test(line) ? snapshotOf(this.engine) : null;
        const { lacking, songs } = snapshot ? lackingOf(this.engine) : { lacking: [], songs: [] };
        const context: BlobContext = { patch: snapshot ? snapshot.patch + insidesText(snapshot.own) + snapshot.song : '', lacking, songs };
        aside(line, context)
            .then((answer) => {
                let text = answer.text;
                // Said already which one is open (`inputIs`).
                if (INPUT.test(line) && text === 'ok') text = this.audio();
                else if (answer.sound) {
                    const given = this.engine.giveSound?.(answer.sound.hash, answer.sound.sound) ?? 'why this engine takes no sounds\nrefused';
                    if (given !== 'ok') text = given;
                } else if (answer.give) {
                    const given = this.engine.give?.(answer.give.hash, answer.give.bytes) ?? 'why this engine takes no bytes\nrefused';
                    if (given !== 'ok') text = given;
                    // Given first, then asked of the engine, which reads them.
                    else if (answer.ask) text = this.engine.say(answer.ask);
                }
                for (const told of answer.tell ?? []) this.tellAll(told);
                client.send(text);
                // The file of a song came: it is read now.
                if (answer.song) this.options.songs?.([answer.song]);
            })
            .catch((error: unknown) => client.send(refusal(error instanceof Error ? error.message : String(error))))
            .finally(() => {
                client.busy = false;
                this.drain(client);
            });
    }

    /**
     * After an edit that names a blob, or a step back: say which bytes the
     * engine lacks, so the page gives what it holds, and which sounds of the
     * song it lacks decoded.
     */
    private lookForLacking(): void {
        if (!this.options.lacking && !this.options.sounds && !this.options.songs) return;
        const { lacking, sounds, songs } = lackingOf(this.engine);
        if (lacking.length) this.options.lacking?.(lacking);
        if (sounds.length) this.options.sounds?.(sounds);
        if (songs.length) this.options.songs?.(songs);
    }

    /** The project does not hold the file of a sound its song plays, or of a song a player plays: whoever has it may give it. */
    fileLost(hash: string): void {
        if (this.lost.has(hash)) return;
        this.lost.add(hash);
        this.tellAll(`missing blob:${hash}`);
    }

    /** The answer to one request, its last line `ok` or `refused`. Events it causes are told first. */
    private answer(client: Client, line: string): string {
        const layout = line.startsWith('layout ') ? line.slice('layout '.length) : null;
        if (OP.test(line) || (layout !== null && OP.test(layout))) return this.edit(line, layout !== null);
        const words = line.split(/\s+/);
        switch (words[0]) {
            case 'song':
                if (words.length === 1) return this.engine.say(line);
                // A song is loaded whole only by the page, from its project.
                if (words[1] === 'load') break;
                // What the song says of a sound is a question, not an edit: nothing is kept.
                if (words[1] === 'sound') return this.engine.say(line);
                // Many ops in one request, all or none.
                if (words[1] === 'ops') return this.songEdits(line);
                // The op as the engine reads it, with no space before it, so the log can read it back.
                return this.songEdit(line.replace(/^song\s+/, ''));
            case 'record':
                return this.record(line, words.slice(1));
            case 'transport':
                return this.transport(line);
            case 'time':
                if (words.length === 1) return this.time();
                break;
            case 'patch':
            case 'check':
                if (words.length === 1) return this.engine.say(line);
                break;
            case 'layout':
                // `layout` lists the layout and `layout check` checks it; `layout tidy` is an edit.
                if (words.length === 1 || (words.length === 2 && words[1] === 'check')) return this.engine.say(line);
                if (words.length === 2 && words[1] === 'tidy') return this.tidy();
                break;
            case 'kinds':
                if (words.length === 1) return this.kinds();
                break;
            case 'inside':
                // `inside <kind>` and `inside <kind> layout` read; anything after is a change.
                if (words.length === 2 || (words.length === 3 && words[2] === 'layout')) return this.engine.say(line);
                return this.regroup(line);
            case 'group':
            case 'ungroup':
                return this.regroup(line);
            case 'ops':
                return this.edits(line);
            case 'addons':
                if (words.length === 1) return this.addons();
                break;
            case 'addon':
                return this.changeAddon(words[1], words.slice(2));
            case 'watch':
                if (words.length === 2) return this.watch(client, words[1]!);
                break;
            case 'unwatch':
                if (words.length === 2) {
                    client.watches.delete(words[1]!);
                    return 'ok';
                }
                break;
            case 'tap':
            case 'past':
                return this.engine.say(line);
            case 'videos':
                if (words.length === 1) return [...this.videos.map((name) => `video ${name}`), 'ok'].join('\n');
                break;
            case 'audio':
                if (words.length === 1) return this.audio();
                if (words.length === 2 && (words[1] === 'mute' || words[1] === 'unmute')) return this.mute(words[1] === 'mute');
                return refusal('a page plays where the browser plays: only its input can be chosen here');
            case 'devices':
                if (words.length === 1) return this.devices();
                break;
            case 'who':
                // Each page holds its own engine, so no one else is on it.
                return 'you 1\nok';
            case 'here':
                return 'ok';
            case 'hold':
                if (!this.holding.size) this.held = 0;
                this.holding.add(client);
                return this.engine.say('hold');
            case 'go':
                this.go(client);
                return 'ok';
            case 'missing':
                if (words.length === 1) return this.missing();
                break;
            case 'note':
            case 'fire':
                // Playing is not editing: a note or a trigger goes in, in a tab that only reads too.
                return this.engine.say(line);
            case 'take': {
                // Keeping what is there is not an edit, but a tab that only reads writes no files.
                if (this.options.readOnly) return refusal(READ_ONLY);
                const number = Number(words[2]);
                if (words.length !== 3 || !Number.isInteger(number) || number < 1) return refusal('expected: take <node> <number>, counted from 1');
                return this.engine.takeSound?.(words[1]!, number) ?? refusal('this engine hands over no sounds');
            }
            case 'pixels':
                if (words.length === 2 || words.length === 3) return pixelsAnswer({ say: (text) => this.engine.say(text), pixels: () => this.engine.pixels?.() ?? new Uint8Array(0) }, line);
                break;
            default:
                break;
        }
        return refusal(`the engine in this page does not do '${words[0]}' yet: run the desktop app, or oj serve, for it`);
    }

    /**
     * An op: what the engine takes is told to every client as `op` (or
     * `layout`) lines, with what a swap of kinds dropped, before the answer,
     * as a served engine tells it. The answer keeps the `undo` lines.
     */
    private edit(line: string, layout: boolean): string {
        if (this.options.readOnly) return refusal(READ_ONLY);
        if (!layout && DESTRUCTIVE.test(line)) this.options.before?.();
        const { lines, ok } = body(this.engine.say(line));
        if (!ok) return [...lines, 'refused'].join('\n');
        const head = layout ? 'layout' : 'op';
        this.tellAll(`${head} ${layout ? line.slice('layout '.length) : line}`);
        const answer: string[] = [];
        for (const said of lines) {
            // A dropped port is said as an op of its own.
            if (said.startsWith('op ')) this.tellAll(layout ? `layout ${said.slice(3)}` : said);
            else if (!isStamp(said)) answer.push(said);
        }
        this.took(lines);
        // A node of a group brings what is inside it: its sounds may have left the engine with the last one.
        if (line.includes('blob:') || (!layout && this.bringOwn([line]))) this.lookForLacking();
        return [...answer, 'ok'].join('\n');
    }

    /** Whether ops bring a node of a kind of the project (a group) into the patch. */
    private bringOwn(ops: readonly string[]): boolean {
        const kinds = ops.flatMap((op) => (/^(node|kind) /.test(op) ? op.split(/\s+/, 3).slice(2) : []));
        if (!kinds.length) return false;
        const own = this.ownKinds();
        return kinds.some((kind) => own.has(kind));
    }

    /** The kinds of the project: every other kind came with the page. */
    private ownKinds(): Set<string> {
        const { lines } = body(this.engine.say('own'));
        return new Set(lines.filter((l) => l.startsWith('own ')).map((l) => l.split(' ', 2)[1]!));
    }

    /**
     * `group`, `ungroup`, or a change `inside` a group: one edit, all or
     * none. The engine says what to tell every client, in order, and what to
     * keep; the answer keeps the `undo` lines.
     */
    private regroup(line: string): string {
        if (this.options.readOnly) return refusal(READ_ONLY);
        if (DESTRUCTIVE.test(line)) this.options.before?.();
        const { lines, ok } = body(this.engine.say(line));
        if (!ok) return [...lines, 'refused'].join('\n');
        for (const said of lines) if (!isStamp(said) && GROUPED.test(said)) this.tellAll(said);
        this.took(lines);
        this.lookForLacking();
        return [...lines.filter((l) => l.startsWith('undo ')), 'ok'].join('\n');
    }

    /**
     * `ops <op>; <op>; ...`: many ops of the patch as one edit, all or none.
     * The engine says what to tell every client, which goes to each as one
     * message; the answer keeps the `undo` lines and whose they are.
     */
    private edits(line: string): string {
        if (this.options.readOnly) return refusal(READ_ONLY);
        const ops = splitOps(line.replace(/^ops\s*/, ''));
        if (ops.some((op) => DESTRUCTIVE.test(op))) this.options.before?.();
        const { lines, ok } = body(this.engine.say(line));
        if (!ok) return [...lines, 'refused'].join('\n');
        this.tellAll(lines.filter((l) => !isStamp(l) && GROUPED.test(l)).join('\n'));
        this.took(lines);
        if (line.includes('blob:') || this.bringOwn(ops)) this.lookForLacking();
        return [...lines.filter((l) => /^undos? /.test(l)), 'ok'].join('\n');
    }

    /** An op of the song: told to every client as `song <op>` and kept, as a served engine keeps it in the song file. */
    private songEdit(op: string): string {
        if (this.options.readOnly) return refusal(READ_ONLY);
        const { lines, ok } = body(this.engine.say(`song ${op}`));
        if (!ok) return [...lines, 'refused'].join('\n');
        this.tellAll(`song ${op}`);
        this.options.keep?.({ patch: [], layout: [], song: [op] });
        this.options.edited?.();
        if (op.includes('blob:')) this.lookForLacking();
        return [...lines, 'ok'].join('\n');
    }

    /**
     * `song ops <op>; <op>; ...`: many ops of the song, taken all or none, as
     * one request on the audio thread. Each is told to every client as `song
     * <op>` and kept, as one by one; what is told goes in one message to
     * each client, not one an op.
     */
    private songEdits(line: string): string {
        if (this.options.readOnly) return refusal(READ_ONLY);
        const { lines, ok } = body(this.engine.say(line));
        if (!ok) return [...lines, 'refused'].join('\n');
        const ops = splitOps(line.replace(/^song\s+ops\s*/, ''));
        const told = ops.map((op) => `song ${op}`).join('\n');
        for (const client of this.clients) if (client.greeted) client.send(told);
        this.options.keep?.({ patch: [], layout: [], song: ops });
        this.options.edited?.();
        if (line.includes('blob:')) this.lookForLacking();
        return [...lines, 'ok'].join('\n');
    }

    /** `record`: whether the song records, or start and stop it; what it does now is told to every client. */
    private record(line: string, words: string[]): string {
        if (words.length && this.options.readOnly) return refusal(READ_ONLY);
        const answer = this.engine.say(line);
        const { lines, ok } = body(answer);
        if (!ok || !words.length) return answer;
        for (const said of lines) if (said.startsWith('record ')) this.tellAll(said);
        this.recording = true;
        this.stopping = words[0] === 'off';
        // A pass that `off` ended goes into the song now.
        if (words[0] === 'off') this.collectTakes();
        return 'ok';
    }

    /**
     * `transport`: what a transport is doing, or a command for it. A change of
     * its tempo, meter, loop or count-in comes back as edits of the patch, made
     * here like any other, so they are kept and undone: all of them, or none.
     */
    private transport(line: string): string {
        const { lines, ok } = body(this.engine.say(line));
        if (!ok) return [...lines, 'refused'].join('\n');
        const edits = lines.filter((l) => l.startsWith('edit ')).map((l) => l.slice('edit '.length));
        if (!edits.length) return [...lines, 'ok'].join('\n');
        return this.edits(`ops ${edits.join('; ')}`);
    }

    /**
     * `missing`: what the patch names and the project lacks, less what the page
     * brings itself: the sounds that ship, and what the song or a player plays,
     * unless the project does not hold its file.
     */
    private missing(): string {
        return this.engine.say('missing').split('\n').flatMap((line) => {
            const [played] = [...missingIn(line, 'wave'), ...missingIn(line, 'sound')];
            if (played) return this.lost.has(played) ? line.replace(/^missing (wave|sound):/, 'missing blob:') : [];
            return missingIn(line, 'blob').some((hash) => this.options.shipped?.has(hash)) ? [] : line;
        }).join('\n');
    }

    /** How many frames the engine made, and at what rate; null before it plays. */
    private frames(): { made: number; rate: number } | null {
        const { lines, ok } = body(this.engine.say('time'));
        const said = ok ? lines.find((l) => l.startsWith('time ')) : undefined;
        const [, , made, rate] = said?.split(' ') ?? [];
        return Number(rate) > 0 ? { made: Number(made), rate: Number(rate) } : null;
    }

    /** `time`: the frame heard now (what was made, less the browser's delay), the frames made, and the rate. */
    private time(): string {
        const now = this.frames();
        if (!now) return refusal('the patch does not play yet');
        const late = Math.round((this.sound().latencyMs / 1000) * now.rate);
        return `time ${Math.max(0, now.made - late)} ${now.made} ${now.rate}\nok`;
    }

    /** `layout tidy`: a place for every node that has none, told to everyone as layout ops. */
    private tidy(): string {
        if (this.options.readOnly) return refusal(READ_ONLY);
        const { lines, ok } = body(this.engine.say('layout tidy'));
        if (!ok) return [...lines, 'refused'].join('\n');
        for (const said of lines) if (said.startsWith('layout ') && !isStamp(said)) this.tellAll(said);
        this.took(lines);
        return 'ok';
    }

    /**
     * Put the patch, its layout, its song and the groups it uses back as a
     * version holds them, as one edit: the engine stamps what changed, and
     * every client is told to read the patch again (`reloaded`). A group the
     * version does not know stays among the kinds, as `ungroup` leaves it. Returns why it could not, or null: refused
     * while the song records, a pass it recorded is still open, or one went
     * into the song after the last snapshot was asked for.
     */
    restore(patch: string, layout: string, song = '', own = ''): string | null {
        if (this.options.readOnly) return READ_ONLY;
        // A pass still open would go into the song put back, as notes it never had;
        // one that went in after the last snapshot is in no version yet, so the step back is asked again.
        if (this.taking() || this.landed) return RECORDING;
        // The groups before the nodes of them, and as they were again when the patch does not load.
        const held = own ? snapshotOf(this.engine).own : '';
        const grouped = own ? body(this.engine.say(`own load\n${own}`)).lines : [];
        const loaded = this.engine.say(`load\n${patch}`);
        const lines = loaded.split('\n');
        if (lines[lines.length - 1] !== 'ok') {
            // Nothing of the step stays, so there is nothing to keep either.
            if (own) this.engine.say(`own only\n${held ?? ''}`);
            return lines.filter((l) => l.startsWith('why ')).map((l) => l.slice(4)).join('; ') || 'the engine refused it';
        }
        lines.push(...grouped);
        const placed = this.engine.say(`layout load\n${layout}`).split('\n');
        // A layout that no longer fits is left as it is: the canvas places what has no place.
        if (placed[placed.length - 1] === 'ok') lines.push(...placed);
        // The song as the version holds it; what changed is kept as ops of the song.
        const sung = body(this.engine.say(`song load\n${song}`));
        const ops = sung.ok ? sung.lines.filter((l) => l.startsWith('song ')).map((l) => l.slice('song '.length)) : [];
        this.took(lines, ops);
        this.lookForLacking();
        // The kinds are read again before the nodes of them.
        for (const said of grouped) if (said.startsWith('kinds changed ')) this.tellAll(said);
        this.tellAll('reloaded');
        if (ops.length) this.tellAll('song reloaded');
        return null;
    }

    /** An edit was taken: its stamps go to be kept, and whoever follows edits hears of it. */
    private took(lines: readonly string[], song: string[] = []): void {
        const stamped = { ...stampsOf(lines), ...(song.length ? { song } : {}) };
        if (stamped.patch.length || stamped.layout.length || stamped.own || song.length) this.options.keep?.(stamped);
        this.options.edited?.();
    }

    /** `addons`: each add-on with whether it is on in this browser. */
    private addons(): string {
        const kept = this.options.addons;
        const { on, always } = chosen(kept?.get() ?? '');
        const lines = (kept?.all ?? []).map((addon) => `addon ${JSON.stringify({ ...addon, on: on(addon) })}`);
        return [...lines, `always ${always ? 'yes' : 'no'}`, 'ok'].join('\n');
    }

    /** `addon add|remove <id>`, `addon always on|off`: kept in this browser, and told to every client when it changed. */
    private changeAddon(verb: string | undefined, rest: string[]): string {
        const kept = this.options.addons;
        const what = rest.length === 1 ? rest[0]! : '';
        const always = verb === 'always' && (what === 'on' || what === 'off');
        if (!kept || !what || !(always || verb === 'add' || verb === 'remove')) {
            return refusal('expected: addon add <id>, addon remove <id> or addon always on|off');
        }
        const now = chosen(kept.get());
        let lines: string[];
        if (always) {
            if (now.always === (what === 'on')) return 'ok';
            lines = now.lines.filter((l) => l !== 'always').concat(what === 'on' ? 'always' : []);
        } else {
            const addon = kept.all.find((a) => a.id === what);
            if (!addon) return refusal(`there is no add-on '${what}'`);
            if (verb === 'remove' && addon.stays) return refusal(`'${what}' cannot be removed: the app needs it`);
            if (now.on(addon) === (verb === 'add')) return 'ok';
            if (verb === 'add' && addon.desktop) return refusal('this add-on needs the desktop app');
            lines = now.lines.filter((l) => l !== `add ${what}` && l !== `remove ${what}`).concat(`${verb} ${what}`);
        }
        kept.set(lines.map((l) => `${l}\n`).join(''));
        this.addonsChanged();
        return 'ok';
    }

    /** The names of the cameras the page can see (`webCameras.ts`). */
    videosAre(names: string[]): void {
        if (names.join('\n') === this.videos.join('\n')) return;
        this.videos = names;
        this.tellAll('videos changed');
    }

    /** The sound input that is open now, and those there are (`webInputs.ts`). */
    inputIs(now: InputNow | null, devices: InputDevice[]): void {
        const changed = JSON.stringify(now) !== JSON.stringify(this.input);
        this.input = now;
        this.inputs = devices;
        if (changed) this.tellAll('audio changed');
    }

    private devices(): string {
        const { rate } = this.sound();
        const yes = (it: boolean) => (it ? 'yes' : 'no');
        const said = this.inputs.map(({ name, isDefault }) => {
            const current = this.input?.device === name;
            return `input ${quoteDevice(name)} default=${yes(isDefault)} current=${yes(current)} channels=${current ? this.input!.channels : 0} rate=${rate} rates=${rate}`;
        });
        return [...said, 'ok'].join('\n');
    }

    /** The person's add-ons changed, here or in another tab. */
    addonsChanged(): void {
        this.tellAll('addons changed');
    }

    /** The kinds as a served engine says them. Every kind in a page came with it, so each is shipped, but the project's own (its groups), which get neither word. */
    private kinds(): string {
        const { lines, ok } = body(this.engine.say('kinds'));
        if (!ok) return [...lines, 'refused'].join('\n');
        const own = this.ownKinds();
        const said = lines.map((line) => {
            if (!line.startsWith('kind {') || !line.endsWith('}')) return line;
            const id = /^kind \{"id":"([^"]*)"/.exec(line)?.[1] ?? '';
            if (own.has(id)) return line;
            const addon = this.options.addons?.all.find((a) => a.kinds.includes(id));
            return `${line.slice(0, -1)},"shipped":true${addon ? `,"addon":${JSON.stringify(addon.id)}` : ''}}`;
        });
        return [...said, 'ok'].join('\n');
    }

    private watch(client: Client, ref: string): string {
        const answer = this.engine.say(`watch ${ref}`);
        const { lines, ok } = body(answer);
        if (!ok) return answer;
        const value = lines.find((l) => l.startsWith('value '));
        client.watches.set(ref, value ?? '');
        return answer;
    }

    private readWatches(): void {
        const now = new Map<string, string>();
        for (const client of this.clients) {
            const changed: string[] = [];
            for (const [ref, last] of client.watches) {
                let line = now.get(ref);
                if (line === undefined) {
                    const { lines, ok } = body(this.engine.say(`watch ${ref}`));
                    line = ok ? (lines.find((l) => l.startsWith('value ')) ?? '') : '';
                    now.set(ref, line);
                }
                if (line && line !== last) {
                    client.watches.set(ref, line);
                    changed.push(line);
                }
            }
            // One message for all: a hundred meters are some four hundred lines, thirty times a second.
            if (changed.length) client.send(changed.join('\n'));
        }
    }

    private passOnTold(): void {
        const { lines, ok } = body(this.engine.say('told'));
        if (!ok) return;
        for (const line of lines) if (/^(print|failed|problem) /.test(line)) this.tellAll(line);
        const said = lines.join('\n');
        // Bytes the patch came to lack with an edit that does not name them: an instrument put in, whose sound is named inside it.
        // Asked of the engine again: they may have come since it said so.
        if (missingIn(said, 'blob').length) this.lookForLacking();
        // A sound the song came to play (a song loaded, a clip moved onto it) is said once.
        const sounds = missingIn(said, 'sound');
        for (const hash of sounds) this.lost.delete(hash);
        if (sounds.length) this.options.sounds?.(sounds);
        const songs = missingIn(said, 'wave');
        if (songs.length) this.options.songs?.(songs);
        // A take of a recorder that something reads now.
        const takes = missingIn(said, 'take');
        if (takes.length) this.options.lacking?.(takes);
    }

    /** The project keeps the sound a node made (`webMade.ts`): the engine and every client are told, as a served engine tells them. */
    made({ node, hash, seconds, past, held }: Omit<MadeSound, 'bytes'> & { hash: string }): void {
        const own = node.split('/').pop();
        if (held) {
            this.tellAll(`taken ${node} ${held} blob:${hash}:${own}-${held}.wav ${seconds.toFixed(6)}`);
            return;
        }
        this.engine.say(`made ${node} ${hash}`);
        // The file was put together on the main thread: how long ago it ended is counted here, in the engine's own frames.
        const now = past && this.frames();
        const ended = now ? ` ended=${(Math.max(0, now.made - past.until) / now.rate).toFixed(3)}` : '';
        this.tellAll(`recorded ${node} blob:${hash}:${past?.name ?? own}.wav ${seconds.toFixed(3)}${past ? ` past=${past.number}` : ''}${ended}${past?.keep === undefined ? '' : ` keep=${past.keep}`}`);
    }

    /** The page's sound started, stopped or has another delay: every client reads `audio` again. */
    soundChanged(): void {
        this.tellAll('audio changed');
    }

    private mute(muted: boolean): string {
        if (this.muted !== muted) {
            this.muted = muted;
            this.tellAll(`audio ${muted ? 'muted' : 'unmuted'}`);
        }
        return 'ok';
    }

    private audio(): string {
        const sound = this.sound();
        // Until the browser lets the page play (a touch, or Start), it is held.
        const fields = [
            'device="This browser"',
            `rate=${sound.rate}`,
            'channels=2',
            'period=128',
            'ahead=0',
            `latency_ms=${sound.latencyMs.toFixed(1)}`,
            `played=${sound.played}`,
            'underruns=0',
            'silent=0',
            `muted=${sound.running && !this.muted ? 'no' : 'yes'}`,
        ];
        const { input } = this;
        const heard = input ? [`input device=${quoteDevice(input.device)} rate=${sound.rate} channels=${input.channels} latency_ms=${input.latencyMs.toFixed(1)} taken=${sound.played} dropped=0`] : [];
        return [`audio ${fields.join(' ')}`, ...heard, 'ok'].join('\n');
    }
}

/** The parts of a `MessagePort` a door uses. */
interface DoorPort {
    postMessage(message: unknown): void;
    onmessage: ((event: MessageEvent) => void) | null;
    close(): void;
}

/**
 * Serve one client's port: its text goes to a door of `hub`, and what the door
 * says goes back. `null` from the client says it closed its end.
 */
export function servePort(hub: WebHub, port: DoorPort): void {
    let door: Door | null = null;
    const leave = () => {
        door?.leave();
        port.close();
    };
    door = hub.connect((text) => port.postMessage(text), leave);
    port.onmessage = (event: MessageEvent) => {
        if (event.data === null) leave();
        else door?.hear(String(event.data));
    };
}
