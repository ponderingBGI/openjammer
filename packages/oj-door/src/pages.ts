/**
 * The pages of Openjammer that are open on this computer, as the door sees
 * them: it listens on this computer only, takes connections from Openjammer's
 * own pages only, and passes an agent's calls to the page the person used
 * last. What the two say is in `src/ai/doorWire.ts`.
 */

import { randomUUID, type KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AskTool } from '../../../src/ai/ask/toolbox';
import { DOOR_PORTS, DOOR_VERSION, readFrame, TURNED_AWAY, type FromDoor } from '../../../src/ai/doorWire';
import { prove } from './key';

export interface Answer {
    ok: boolean;
    text: string;
}

/** Larger than any answer (`runTool.ts` cuts them at 24,000 characters). */
const LARGEST_FRAME = 1 << 20;
/** How long a call may take. Writing a node builds it, and a song is rendered. */
const CALL_MS = 60_000;
const LONG_CALL_MS = 120_000;
/** Somebody may listen, mend and listen again. */
const LISTEN_MS = 41 * 60_000;
/** An app that is started again is back by then. */
const BACK_MS = 10 * 60_000;
const TAKEN_UP_MS = 1_000;
const LONG_CALLS: Readonly<Record<string, number>> = { write_node: LONG_CALL_MS, export_song: LONG_CALL_MS, listen: LISTEN_MS };
/** How long the person is waited for: under the 60 s after which many clients give up on a tool. */
const PERSON_MS = 50_000;

const say = {
    none: 'Openjammer is not open, or does not know of you yet. Call `open`, or ask the person to open it and let you in.',
    waiting: 'Openjammer is asking the person whether to let you in, and they have not answered yet. Ask them to say yes there, then try again.',
    away: 'The person did not let you in. Leave Openjammer alone unless they ask you to try again; then call `open`.',
    gone: 'Openjammer closed while it worked on this. It may be done or not: look at the patch before you try again.',
    slow: 'Openjammer has not answered yet. It may still be working on this: look at the patch before you try again.',
    dropped: 'Nobody waits for this any more.',
};

interface Page {
    socket: WebSocket;
    in: boolean;
    /** What it can do; null when it did not say so in a way that can be read. */
    tools: AskTool[] | null;
}

interface Call {
    page: Page;
    done: (answer: Answer) => void;
}

/** Whether a page at this address is one of Openjammer's: the site, the desktop app, or one served from this computer. */
export function isOurs(origin: string | undefined, extra?: string): boolean {
    if (!origin) return false;
    if (origin === extra || origin === 'tauri://localhost') return true;
    let url: URL;
    try {
        url = new URL(origin);
    } catch {
        return false;
    }
    if (url.origin !== origin) return false;
    if (url.protocol === 'https:' && !url.port && (url.hostname === 'openjammer.app' || url.hostname.endsWith('.openjammer.app'))) return true;
    if (!url.port && url.hostname === 'tauri.localhost') return true;
    return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

/** Whether the request was made to this computer by its own name: another name that leads here is a trick (DNS rebinding). */
export function isLoopbackHost(host: string | undefined): boolean {
    return /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '');
}

export class Pages {
    /** Where the door listens; 0 when no port was free. */
    port = 0;
    /** Called with the tools of the page that the calls go to, whenever that may be another one. */
    onTools: (tools: AskTool[]) => void = () => {};

    /** The page the person used last comes last. */
    #pages: Page[] = [];
    #calls = new Map<number, Call>();
    #waiting = new Set<() => void>();
    #turnedAway = false;
    #nextCall = 1;
    #run = randomUUID();
    #name: Promise<string>;
    #server: Server | undefined;
    #key: KeyObject;
    #extraOrigin: string | undefined;

    /** `name` is the agent's, once it is known: a page is not answered before that. */
    constructor(name: Promise<string>, key: KeyObject, extraOrigin?: string) {
        this.#name = name;
        this.#key = key;
        this.#extraOrigin = extraOrigin;
    }

    /** Listen on the first free port. */
    async listen(ports: readonly number[] = DOOR_PORTS): Promise<void> {
        const sockets = new WebSocketServer({ noServer: true, maxPayload: LARGEST_FRAME });
        for (const port of ports) {
            const server = createServer((_request, response) => response.writeHead(404).end());
            server.on('upgrade', (request: IncomingMessage, socket, head) => {
                if (!isLoopbackHost(request.headers.host) || !isOurs(request.headers.origin, this.#extraOrigin)) {
                    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
                    return;
                }
                sockets.handleUpgrade(request, socket, head, (page) => this.#greet(page));
            });
            const listens = await new Promise<boolean>((resolve) => {
                server.once('error', () => resolve(false));
                server.listen(port, '127.0.0.1', () => resolve(true));
            });
            if (!listens) continue;
            const at = server.address();
            this.port = at && typeof at === 'object' ? at.port : port;
            this.#server = server;
            return;
        }
    }

    close(): void {
        for (const page of this.#pages) page.socket.terminate();
        this.#server?.close();
    }

    /** Whether a page has let the agent in. */
    get isIn(): boolean {
        return this.#pages.some((page) => page.in);
    }

    /** The page the calls go to, or will once the person lets the agent in. */
    get #target(): Page | undefined {
        return this.#pages.findLast((page) => page.in) ?? this.#pages.at(-1);
    }

    /** Whether a page is there, let in or not. */
    get isThere(): boolean {
        return this.#pages.length > 0;
    }

    /** Ask the person, where a page is there, and wait until one lets the agent in. Null when it did; else why not. */
    async letIn(signal?: AbortSignal, ms = PERSON_MS): Promise<Answer | null> {
        this.#turnedAway = false;
        const until = Date.now() + ms;
        for (let knocked: Page | undefined; !this.isIn; ) {
            const left = until - Date.now();
            if (this.#turnedAway) return { ok: false, text: say.away };
            if (left <= 0 || signal?.aborted) return { ok: false, text: this.isThere ? say.waiting : say.none };
            const page = this.#pages.at(-1);
            if (page && page !== knocked) send(page, { knock: true });
            knocked = page;
            await this.#change(left, signal);
        }
        return null;
    }

    /** Long work goes on by itself after Openjammer was started again: who asked for it waits for that, and hears what came of it. */
    async call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Answer> {
        let answer = await this.#callOnce(tool, args, signal);
        while (tool === 'listen' && typeof args.mend === 'string' && !answer.ok && answer.text === say.gone && !signal?.aborted) {
            if (await this.letIn(signal, BACK_MS)) break;
            // Openjammer takes it up once the song is open.
            await new Promise((resolve) => setTimeout(resolve, TAKEN_UP_MS));
            answer = await this.#callOnce(tool, { mend: '?' }, signal);
        }
        return answer;
    }

    async #callOnce(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Answer> {
        if (!this.isIn) {
            if (!this.isThere) return { ok: false, text: this.#turnedAway ? say.away : say.none };
            const not = await this.letIn(signal);
            if (not) return not;
        }
        const page = this.#target!;
        const id = this.#nextCall++;
        return new Promise((resolve) => {
            const giveUp = (text: string) => {
                send(page, { drop: id });
                done({ ok: false, text });
            };
            const aborted = () => giveUp(say.dropped);
            const timer = setTimeout(() => giveUp(say.slow), LONG_CALLS[tool] ?? CALL_MS);
            const done = (answer: Answer) => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', aborted);
                this.#calls.delete(id);
                resolve(answer);
            };
            this.#calls.set(id, { page, done });
            signal?.addEventListener('abort', aborted);
            send(page, { id, tool, args });
        });
    }

    /** Until a page comes, goes or lets the agent in, or the time is over. */
    #change(ms: number, signal?: AbortSignal): Promise<void> {
        return new Promise((resolve) => {
            const over = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', over);
                this.#waiting.delete(over);
                resolve();
            };
            const timer = setTimeout(over, ms);
            signal?.addEventListener('abort', over);
            this.#waiting.add(over);
        });
    }

    #changed(): void {
        const tools = this.#target?.tools;
        if (tools) this.onTools(tools);
        for (const over of [...this.#waiting]) over();
    }

    #greet(socket: WebSocket): void {
        let page: Page | undefined;
        socket.on('error', () => socket.terminate());
        socket.on('message', (data, binary) => {
            const frame = binary ? null : readFrame(String(data));
            if (!frame) return;
            if (page) this.#hear(page, frame);
            else if (frame.hello === 'openjammer') {
                page = { socket, in: false, tools: readTools(frame.tools) };
                void this.#meet(page, String(frame.nonce));
            }
        });
        socket.on('close', (code) => {
            if (!page) return;
            const gone = page;
            this.#pages = this.#pages.filter((one) => one !== gone);
            if (code === TURNED_AWAY && !this.isIn) this.#turnedAway = true;
            for (const call of [...this.#calls.values()]) if (call.page === gone) call.done({ ok: false, text: code === TURNED_AWAY ? say.away : say.gone });
            this.#changed();
        });
    }

    async #meet(page: Page, nonce: string): Promise<void> {
        const name = await this.#name;
        if (page.socket.readyState !== page.socket.OPEN) return;
        this.#turnedAway = false;
        this.#pages.push(page);
        const run = this.#run;
        send(page, { door: DOOR_VERSION, run, agent: { name }, proof: prove(this.#key, { port: this.port, nonce, run, name }) });
        this.#changed();
    }

    #hear(page: Page, frame: Record<string, unknown>): void {
        if (frame.in === true) {
            page.in = true;
            this.#use(page);
        } else if (frame.focus === true) this.#use(page);
        else if (typeof frame.id === 'number') {
            const call = this.#calls.get(frame.id);
            if (call?.page === page) call.done({ ok: frame.ok === true, text: String(frame.text ?? '') });
        }
    }

    /** The person is at this page now. */
    #use(page: Page): void {
        if (this.#pages.includes(page)) this.#pages = [...this.#pages.filter((one) => one !== page), page];
        this.#changed();
    }
}

function send(page: Page, frame: FromDoor): void {
    if (page.socket.readyState === page.socket.OPEN) page.socket.send(JSON.stringify(frame));
}

/** The tools a page says it has, or null when they do not read as tools. */
function readTools(tools: unknown): AskTool[] | null {
    if (!Array.isArray(tools) || !tools.length) return null;
    const isTool = (tool: Partial<AskTool> | null) => typeof tool?.name === 'string' && typeof tool.description === 'string' && tool.parameters?.type === 'object';
    return tools.every(isTool) ? (tools as AskTool[]) : null;
}
