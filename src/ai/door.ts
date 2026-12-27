/**
 * The page's side of the door for outside agents: a coding agent the person
 * already uses (Claude Desktop, Claude Code, Codex, ...) works on the patch
 * that is open here. The agent's own program listens on this computer
 * (`packages/oj-door`) and this page connects to it.
 *
 * On a site, nothing connects before the person asked for it, said "always", or
 * came by a link an agent opened (`#agent=<port>`). The desktop app is always
 * there for an agent to find, or the agent would open the site instead; the
 * person is asked once it knocks. No call runs before they let that agent in. There is no interface here: the canvas draws the question
 * and the state from `useDoor`, and the work from `onDoorWork`.
 */

import { create } from 'zustand';
import { isDesktopCore } from '../core/coreSwitch';
import { loadAskWork } from './ask/loadWork';
import { DOOR_PORTS, DOOR_VERSION, greetingText, readFrame, TURNED_AWAY, type FromPage, type Greeting } from './doorWire';

export interface DoorAgent {
    port: number;
    name: string;
}

export interface DoorState {
    /** `asking` comes first: an agent waits for the person's answer, whoever else is in. */
    state: 'off' | 'looking' | 'asking' | 'open';
    /** The agents that are let in. */
    agents: DoorAgent[];
    /** The agent to ask the person about. */
    asking: DoorAgent | null;
    /** The browser was told not to let this page reach programs on this computer; only its site settings can change that. */
    blocked: boolean;
    /** An agent opened this page while Openjammer was open in another tab, which has the agent now; the browser did not let this one close. */
    elsewhere: boolean;
}

export interface DoorWork {
    agent: string;
    tool: string;
    running: boolean;
    /** The nodes it touched, once it is done. */
    touched: string[];
    /** What the agent was answered, once it is done. */
    text: string;
}

export const useDoor = create<DoorState>(() => ({ state: 'off', agents: [], asking: null, blocked: false, elsewhere: false }));

/** The agents that need not ask again: name and key, since any program on this computer can use a name. */
const ALWAYS = 'openjammer.agents.always';
/** The doors let in from this tab, run and key, so a reload does not ask again. */
const THIS_TAB = 'openjammer.agents.tab';
const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 30_000;
/** How long a page an agent opened waits for one that was open already to take the agent over. */
const HAND_OVER_MS = 400;

interface Link extends DoorAgent {
    socket: WebSocket;
    /** Sent with hello, for the door to sign. */
    nonce: string;
    /** The door answered hello, once; what it said may still be checked. */
    greeted: boolean;
    /** Empty until the door said who it is. */
    run: string;
    /** The key the door proved to hold; empty when it proved none, and then nothing about it is remembered. */
    key: string;
    in: boolean;
    /** The person is to be asked about it. */
    ask: boolean;
    /** Its calls, one after the other. */
    calls: Promise<void>;
    dropped: Set<number>;
}

const links = new Map<number, Link>();
const listeners = new Set<(work: DoorWork) => void>();
/** The ports to try, over and over. */
let ports = new Set<number>();
/** The ports whose agent the person asked for: they are asked about it as soon as it is found. */
const wanted = new Set<number>();
/** The ports whose agent was sent away: left alone until the person asks for agents again. */
const away = new Set<number>();
/** The person asked for agents and none was answered yet. */
let looking = false;
let wait = FIRST_WAIT_MS;
let timer: ReturnType<typeof setTimeout> | undefined;
let started = false;
let channel: BroadcastChannel | null = null;

/** Be told of the work of the agents, as it starts and as it ends. Returns how to stop being told. */
export function onDoorWork(listener: (work: DoorWork) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Run one call for an agent, telling the listeners. The browser's own agent (`webmcp.ts`) comes this way too. */
export async function runForAgent(agent: string, tool: string, args: unknown): Promise<{ ok: boolean; text: string }> {
    tell({ agent, tool, running: true, touched: [], text: '' });
    const { ok, text, touched = [] } = await loadAskWork().then(
        async ({ runAskTool, heardBy }) => {
            const answer = await runAskTool(tool, args, { label: agent });
            return { ...answer, ...(await heardBy(undefined, answer)) };
        },
        () => ({ ok: false, text: 'Openjammer could not load what carries this out: try again.', touched: [] }),
    );
    tell({ agent, tool, running: false, touched, text });
    return { ok, text };
}

function tell(work: DoorWork): void {
    for (const listener of listeners) {
        try {
            listener(work);
        } catch (error) {
            console.error('[door] a listener failed:', error);
        }
    }
}

/** Called once, when the page is up: an agent opened it, or one was let in for good. */
export function startDoor(): void {
    if (started) return;
    started = true;
    listenToPage();
    if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel('openjammer.agents');
        channel.onmessage = ({ data }: MessageEvent<{ agent?: number; taken?: number } | null>) => {
            if (typeof data?.agent !== 'number' || !DOOR_PORTS.includes(data.agent)) return;
            channel?.postMessage({ taken: data.agent });
            want(data.agent);
        };
    }
    const given = /^#agent=(\d+)$/.exec(window.location.hash);
    const port = given ? Number(given[1]) : 0;
    if (given) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    if (DOOR_PORTS.includes(port)) void takeOver(port);
    else if (isDesktopCore(window.location) || remembered(localStorage, ALWAYS).length || remembered(sessionStorage, THIS_TAB).length) look(DOOR_PORTS);
}

/**
 * An agent opened this page. A page that was open already takes the agent,
 * since the person's work is there and a second page could only read it; then
 * this one closes, where the browser lets it.
 */
async function takeOver(port: number): Promise<void> {
    const other = channel;
    if (other) {
        const taken = await new Promise<boolean>((resolve) => {
            const heard = ({ data }: MessageEvent<{ taken?: number } | null>) => {
                if (data?.taken === port) resolve(true);
            };
            other.addEventListener('message', heard);
            setTimeout(() => {
                other.removeEventListener('message', heard);
                resolve(false);
            }, HAND_OVER_MS);
            other.postMessage({ agent: port });
        });
        if (taken) {
            useDoor.setState({ elsewhere: true });
            window.close();
            return;
        }
    }
    want(port);
}

function want(port: number): void {
    wanted.add(port);
    away.delete(port);
    const link = links.get(port);
    if (link?.run && !link.in) link.ask = true;
    look([port]);
}

/** The person wants to use an agent of their own: find the ones that run now, and those that start later. */
export function lookForAgents(): void {
    listenToPage();
    looking = true;
    away.clear();
    for (const port of DOOR_PORTS) wanted.add(port);
    for (const link of links.values()) link.ask ||= !!link.run && !link.in;
    look(DOOR_PORTS);
}

/** The person said yes to the agent in `asking`: for now, or `always` for one of this name. */
export function letIn(always: boolean): void {
    const link = askedAbout();
    if (!link) return;
    if (always) {
        remember(localStorage, ALWAYS, link, link.name);
        look(DOOR_PORTS);
    }
    answered();
    admit(link);
}

/** The person said no to the agent in `asking`. */
export function turnAway(): void {
    const link = askedAbout();
    if (!link) return;
    answered();
    sendAway(link);
    publish();
}

/** The person has their agent, or said no: one that turns up later has to knock before they are asked again. */
function answered(): void {
    looking = false;
    wanted.clear();
}

/** End it with one agent, or with all of them. "Always" is taken back with it. */
export function stop(port?: number): void {
    const ended = [...links.values()].filter((link) => port === undefined || link.port === port);
    for (const link of ended) {
        forget(localStorage, ALWAYS, link, link.name);
        sendAway(link);
    }
    if (port === undefined) {
        write(localStorage, ALWAYS, []);
        answered();
        ports = new Set();
        clearTimeout(timer);
    }
    publish();
}

function sendAway(link: Link): void {
    away.add(link.port);
    forget(sessionStorage, THIS_TAB, link, link.run);
    links.delete(link.port);
    link.in = false;
    link.socket.close(TURNED_AWAY, 'the person said no');
}

function askedAbout(): Link | undefined {
    return [...links.values()].find((link) => link.ask && link.run && !link.in);
}

function admit(link: Link): void {
    link.in = true;
    link.ask = false;
    remember(sessionStorage, THIS_TAB, link, link.run);
    send(link, { in: true });
    publish();
}

/** Try these ports now, and then again after longer and longer waits. */
function look(more: Iterable<number>): void {
    ports = new Set([...ports, ...more]);
    wait = FIRST_WAIT_MS;
    void scan();
    publish();
}

async function scan(): Promise<void> {
    clearTimeout(timer);
    timer = setTimeout(() => {
        // A page nobody looks at stays quiet; it looks again when the person is back.
        // The app does not: the person may be in Claude's window, which covers it.
        if (!isDesktopCore(window.location)) {
            if (document.visibilityState === 'hidden') return;
            wait = Math.min(wait * 2, LONGEST_WAIT_MS);
        }
        void scan();
    }, wait);
    const blocked = await isBlocked();
    if (blocked !== useDoor.getState().blocked) useDoor.setState({ blocked });
    if (blocked) return;
    for (const port of ports) if (!links.has(port) && !away.has(port)) connect(port);
}

/** Chrome asks the person before a site may reach programs on their computer. Browsers that do not ask do not know the name. */
async function isBlocked(): Promise<boolean> {
    try {
        return (await navigator.permissions.query({ name: 'loopback-network' as PermissionName })).state === 'denied';
    } catch {
        return false;
    }
}

function connect(port: number): void {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const link: Link = { port, name: '', socket, nonce, greeted: false, run: '', key: '', in: false, ask: false, calls: Promise.resolve(), dropped: new Set() };
    links.set(port, link);
    socket.onopen = async () => {
        const work = await loadAskWork().catch(() => null);
        // Without its tools there is nothing to offer: the port is tried again.
        if (!work) return socket.close();
        send(link, {
            hello: 'openjammer',
            version: DOOR_VERSION,
            nonce,
            page: { title: document.title, desktop: isDesktopCore(window.location) },
            tools: work.ASK_TOOLS.filter((tool) => !tool.desktop || isDesktopCore(window.location)),
        });
    };
    socket.onmessage = ({ data }) => hear(link, readFrame(data));
    socket.onclose = () => {
        if (links.get(port) !== link) return;
        links.delete(port);
        const was = link.in;
        link.in = false;
        publish();
        // From a terminal each command is a door of its own: the next one comes soon.
        if (was) look([]);
    };
}

function hear(link: Link, frame: Record<string, unknown> | null): void {
    if (!frame || links.get(link.port) !== link) return;
    if (!link.greeted) {
        const name = (frame.agent as { name?: unknown } | undefined)?.name;
        if (typeof frame.run !== 'string' || !frame.run || typeof name !== 'string') return;
        link.greeted = true;
        void meet(link, { port: link.port, nonce: link.nonce, run: frame.run, name }, frame.proof);
    } else if (frame.knock === true) {
        if (!link.in) link.ask = true;
        publish();
    } else if (typeof frame.drop === 'number') {
        link.dropped.add(frame.drop);
    } else if (typeof frame.id === 'number' && typeof frame.tool === 'string') {
        const { id, tool, args } = frame as { id: number; tool: string; args: unknown };
        if (!link.in) return send(link, { id, ok: false, text: 'Nobody let you in yet.' });
        link.calls = link.calls.then(async () => {
            // Sent away, or given up on, while it waited its turn.
            if (!link.in || link.dropped.delete(id)) return;
            send(link, { id, ...(await runForAgent(link.name, tool, args)) });
        });
    }
}

async function meet(link: Link, greeting: Greeting, proof: unknown): Promise<void> {
    const key = await provenKey(greeting, proof);
    if (links.get(link.port) !== link) return;
    link.key = key;
    link.run = greeting.run;
    link.name = greeting.name.replace(/\p{C}/gu, '').trim().slice(0, 40) || 'An agent';
    if (isRemembered(sessionStorage, THIS_TAB, link, link.run) || isRemembered(localStorage, ALWAYS, link, link.name)) admit(link);
    else {
        link.ask ||= wanted.has(link.port);
        publish();
    }
}

/** The public key whose holder signed this greeting, or '' for none. */
async function provenKey(greeting: Greeting, proof: unknown): Promise<string> {
    const { key, signature } = (proof ?? {}) as { key?: unknown; signature?: unknown };
    if (typeof key !== 'string' || typeof signature !== 'string') return '';
    try {
        const bytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
        const held = await crypto.subtle.importKey('spki', bytes(key), algorithm, false, ['verify']);
        return (await crypto.subtle.verify(algorithm, held, bytes(signature), new TextEncoder().encode(greetingText(greeting)))) ? key : '';
    } catch {
        return '';
    }
}

function send(link: Link, frame: FromPage): void {
    if (link.socket.readyState === WebSocket.OPEN) link.socket.send(JSON.stringify(frame));
}

function publish(): void {
    const agents = [...links.values()].filter((link) => link.in).map(({ port, name }) => ({ port, name }));
    const first = askedAbout();
    const asking = first ? { port: first.port, name: first.name } : null;
    useDoor.setState({ agents, asking, state: asking ? 'asking' : agents.length ? 'open' : looking ? 'looking' : 'off' });
}

let listening = false;
function listenToPage(): void {
    if (listening) return;
    listening = true;
    window.addEventListener('focus', () => {
        for (const link of links.values()) if (link.in) send(link, { focus: true });
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && ports.size) look([]);
    });
}

/** A list of words kept in the browser; empty where the browser keeps nothing. */
function remembered(storage: Storage, key: string): string[] {
    try {
        const kept: unknown = JSON.parse(storage.getItem(key) ?? '[]');
        return Array.isArray(kept) ? kept.filter((word) => typeof word === 'string') : [];
    } catch {
        return [];
    }
}

/** `what` of the agent, its name or its run, counts only together with the key it proved to hold. */
const word = (link: Link, what: string) => `${link.key} ${what}`;

function isRemembered(storage: Storage, list: string, link: Link, what: string): boolean {
    return !!link.key && remembered(storage, list).includes(word(link, what));
}

function remember(storage: Storage, list: string, link: Link, what: string): void {
    if (link.key) write(storage, list, [...new Set([...remembered(storage, list), word(link, what)])].slice(-20));
}

function forget(storage: Storage, list: string, link: Link, what: string): void {
    write(storage, list, remembered(storage, list).filter((kept) => kept !== word(link, what)));
}

function write(storage: Storage, key: string, words: string[]): void {
    try {
        storage.setItem(key, JSON.stringify(words));
    } catch {
        // Kept nowhere: the person is asked again next time.
    }
}
