/**
 * The door of the engine in a page: it speaks the lines `oj serve` speaks at
 * its WebSocket door (`core/README.md`, "The engine as a service"), so that
 * `CoreSession` talks to an engine in this page as it talks to one on the
 * computer, over a `MessagePort` instead of a socket. One {@link WebHub}
 * holds the engine; each client that connects gets a door of its own, and
 * what one does is told to all, as a served engine tells it.
 *
 * What `oj-web` answers by itself is passed through (`patch`, `layout`,
 * `check`, `kinds`, ops, `watch`). What a served engine tells every client
 * of an edit (`op`, `layout`) is told here as the engine takes it. What it
 * does not do in a page (files, devices, plugins, the song, renders, ...) is
 * refused with a reason, as a served engine refuses what it cannot do, so
 * each part of the interface says so in its own place.
 *
 * Pure: no AudioWorklet, no DOM. The processor drives it; tests drive it in
 * Node with the same engine module.
 */

/** How the door reaches the engine: `WebEngine.say`, or a stand-in in tests. */
export interface Engine {
    say(text: string): string;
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
export interface Door {
    hear(text: string): void;
    leave(): void;
}

/** The protocol version, as in `hello oj 1`. */
const VERSION = 1;
/** The heads of an op line, of the patch or (after `layout `) of the layout. */
const OP = /^(node|del|wire|unwire|set|unset|kind) /;
/** How often a watched output is read again and told when it changed, in Hz (as a served engine). */
export const WATCH_HZ = 30;
/** How often what the running patch said (`told`) is passed on, in Hz. */
export const TOLD_HZ = 10;

interface Client {
    send(text: string): void;
    close(): void;
    greeted: boolean;
    watches: Map<string, string>;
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

export class WebHub {
    private readonly clients = new Set<Client>();
    /** Held by a client (`audio mute`): the patch runs on and the page hears silence. */
    muted = false;
    private sinceWatch = 0;
    private sinceTold = 0;

    /**
     * @param engine the engine, with the patch already loaded and running
     * @param word what a client must greet with: the page makes one up, as a
     *   served engine does, so a stray port cannot talk to it
     * @param sound what `audio` says, read when asked
     */
    private readonly engine: Engine;
    private readonly word: string;
    private readonly sound: () => WebSound;

    constructor(engine: Engine, word: string, sound: () => WebSound) {
        this.engine = engine;
        this.word = word;
        this.sound = sound;
    }

    /** A client connects: `send` carries lines to it, `close` ends its port. */
    connect(send: (text: string) => void, close: () => void): Door {
        const client: Client = { send, close, greeted: false, watches: new Map() };
        this.clients.add(client);
        return {
            hear: (text) => {
                for (const line of text.split('\n')) this.hear(client, line.replace(/\r$/, ''));
            },
            leave: () => {
                this.clients.delete(client);
            },
        };
    }

    /**
     * Time passes: `frames` frames at `rate`. Watched outputs are read again at
     * {@link WATCH_HZ} and told where they changed; what the patch said is
     * passed on at {@link TOLD_HZ}.
     */
    tick(frames: number, rate: number): void {
        this.sinceWatch += frames;
        this.sinceTold += frames;
        if (this.sinceWatch >= rate / WATCH_HZ) {
            this.sinceWatch = 0;
            this.readWatches();
        }
        if (this.sinceTold >= rate / TOLD_HZ) {
            this.sinceTold = 0;
            this.passOnTold();
        }
    }

    private tellAll(line: string): void {
        for (const client of this.clients) if (client.greeted) client.send(line);
    }

    private hear(client: Client, line: string): void {
        if (!line) return;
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
            client.close();
            return;
        }
        client.send(this.answer(client, line.trim()));
    }

    /** The answer to one request, its last line `ok` or `refused`. Events it causes are told first. */
    private answer(client: Client, line: string): string {
        const layout = line.startsWith('layout ') ? line.slice('layout '.length) : null;
        if (OP.test(line) || (layout !== null && OP.test(layout))) return this.edit(line, layout !== null);
        const words = line.split(/\s+/);
        switch (words[0]) {
            case 'patch':
            case 'check':
                if (words.length === 1) return this.engine.say(line);
                break;
            case 'layout':
                // `layout` lists the layout; `layout check` and `layout tidy` are the engine's.
                if (words.length === 1 || (words.length === 2 && (words[1] === 'check' || words[1] === 'tidy'))) return this.engine.say(line);
                break;
            case 'kinds':
                if (words.length === 1) return this.kinds();
                break;
            case 'watch':
                if (words.length === 2) return this.watch(client, words[1]!);
                break;
            case 'unwatch':
                if (words.length === 2) {
                    client.watches.delete(words[1]!);
                    return 'ok';
                }
                break;
            case 'audio':
                if (words.length === 1) return this.audio();
                if (words.length === 2 && (words[1] === 'mute' || words[1] === 'unmute')) return this.mute(words[1] === 'mute');
                return refusal('the sound of a page is the browser’s: it has no devices to choose from here');
            case 'who':
                // Each page holds its own engine, so no one else is on it.
                return 'you 1\nok';
            case 'here':
                return 'ok';
            case 'missing':
                if (words.length === 1) return this.engine.say(line);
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
        const { lines, ok } = body(this.engine.say(line));
        if (!ok) return [...lines, 'refused'].join('\n');
        const head = layout ? 'layout' : 'op';
        this.tellAll(`${head} ${layout ? line.slice('layout '.length) : line}`);
        const answer: string[] = [];
        for (const said of lines) {
            // A dropped port is said as an op of its own.
            if (said.startsWith('op ')) this.tellAll(layout ? `layout ${said.slice(3)}` : said);
            // Stamps are for merging, which this door does not offer yet.
            else if (!said.startsWith('stamped ')) answer.push(said);
        }
        return [...answer, 'ok'].join('\n');
    }

    /** The kinds as a served engine says them. Every kind in a page came with it, so each is shipped. */
    private kinds(): string {
        const { lines, ok } = body(this.engine.say('kinds'));
        if (!ok) return [...lines, 'refused'].join('\n');
        return [...lines.map((l) => (l.startsWith('kind {') && l.endsWith('}') ? `${l.slice(0, -1)},"shipped":true}` : l)), 'ok'].join('\n');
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
            for (const [ref, last] of client.watches) {
                let line = now.get(ref);
                if (line === undefined) {
                    const { lines, ok } = body(this.engine.say(`watch ${ref}`));
                    line = ok ? (lines.find((l) => l.startsWith('value ')) ?? '') : '';
                    now.set(ref, line);
                }
                if (line && line !== last) {
                    client.watches.set(ref, line);
                    client.send(line);
                }
            }
        }
    }

    private passOnTold(): void {
        const { lines, ok } = body(this.engine.say('told'));
        if (!ok) return;
        for (const line of lines) if (/^(print|failed|problem) /.test(line)) this.tellAll(line);
    }

    /** The page's sound started or stopped: every client reads `audio` again. */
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
        return `audio ${fields.join(' ')}\nok`;
    }
}

/** The parts of a `MessagePort` a door uses. */
export interface DoorPort {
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
