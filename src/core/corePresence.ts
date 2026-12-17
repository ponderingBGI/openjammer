/**
 * Presence on the core: who else is on the engine this page talks to, with
 * their name, colour, pointer, the level they look at and what they chose.
 *
 * Each page says what it shows of itself with `here <fields>`; the engine tells
 * the other clients as `here <client> <fields>` and, when that client leaves,
 * `gone <client>` (see "The engine as a service" in `core/README.md`). A page
 * that comes in asks `who`. None of it is an edit: the engine writes nothing of
 * it, and it goes when the page does.
 *
 * The fields this page says, one line of at most 1024 bytes:
 *
 *     name="Ann" colour=#3b82f6 at=120.5,40|- view=<store id>|- chosen=<id>,<id>|-
 *
 * A person on another computer is said on by the page linked to them, as a
 * client of its own, with `remote=yes` after the colour.
 *
 * What another page said is read as said by a stranger: a name is cut to one
 * line of 40 characters and shown as text, a colour is taken only as `#rrggbb`,
 * a pointer only as two finite numbers, and the ids only as words.
 */

import type { PeerPresence } from '../collab/types';
import type { Position } from '../engine/types';
import type { CoreSession, CoreStatus } from './CoreSession';
import { quoteText, unquoteText, words } from './protocol';
import {
    cleanColor,
    cleanName,
    readOwnSettings,
    useCorePresence,
    writeOwnSettings,
    type CorePresenceStore,
    type PresenceLink,
} from './corePresenceStore';

/** The most a page says of itself in one `here`, in bytes (the engine's limit). */
export const PRESENCE_BYTES = 1024;

/**
 * The least time between two `here` lines this page says. The engine takes 20
 * a second; a page says at most about 16, so a pointer that moves all the time
 * never meets the limit, and the last place is always said.
 */
export const PRESENCE_EVERY_MS = 60;

/** How many chosen ids a page tells at most; the rest are left out. */
const CHOSEN_LIMIT = 64;
/** The longest id read from another page. */
const ID_LIMIT = 256;
/** How far from the origin a pointer is believed. */
const FAR = 1e7;

/** What a page shows of itself, as the fields of a `here` line. */
export function presenceFields(
    self: Pick<PeerPresence, 'name' | 'color' | 'cursor' | 'viewNodeId' | 'selection'>,
    options: { remote?: boolean } = {},
): string {
    const at = self.cursor && Number.isFinite(self.cursor.x) && Number.isFinite(self.cursor.y)
        ? `${round(self.cursor.x)},${round(self.cursor.y)}`
        : '-';
    const view = self.viewNodeId && isId(self.viewNodeId) ? self.viewNodeId : '-';
    // A person on another computer, said on by the page linked to them (`coreRemote.ts`).
    const remote = options.remote ? ' remote=yes' : '';
    const head = `name=${quoteText(cleanName(self.name))} colour=${cleanColor(self.color) ?? '#3b82f6'}${remote} at=${at} view=${view}`;
    // As many chosen ids as fit the line.
    let chosen = '';
    for (const id of self.selection.slice(0, CHOSEN_LIMIT)) {
        if (!isId(id)) continue;
        const next = chosen ? `${chosen},${id}` : id;
        if (new TextEncoder().encode(`${head} chosen=${next}`).length > PRESENCE_BYTES) break;
        chosen = next;
    }
    return `${head} chosen=${chosen || '-'}`;
}

/** Read what another client said of itself. Unknown fields are let be; bad values are dropped. */
export function parsePresence(client: string, fields: string, now = Date.now()): PeerPresence {
    const found: PeerPresence = { peerId: client, name: `Someone ${client}`, color: '#8b5cf6', cursor: null, viewNodeId: null, selection: [], lastSeen: now };
    for (const word of words(fields)) {
        const eq = word.indexOf('=');
        if (eq <= 0) continue;
        const key = word.slice(0, eq);
        const value = word.slice(eq + 1);
        if (key === 'name') {
            const name = cleanName(unquoteText(value));
            if (name) found.name = name;
        } else if (key === 'colour') {
            found.color = cleanColor(value) ?? found.color;
        } else if (key === 'at') {
            const [x, y] = value.split(',').map(Number);
            found.cursor = value !== '-' && isNear(x) && isNear(y) ? { x: x!, y: y! } : null;
        } else if (key === 'view') {
            found.viewNodeId = value !== '-' && isId(value) ? value : null;
        } else if (key === 'remote') {
            if (value === 'yes') found.remote = true;
        } else if (key === 'chosen') {
            found.selection = value === '-' ? [] : value.split(',').filter(isId).slice(0, CHOSEN_LIMIT);
        }
    }
    return found;
}

function isId(id: string): boolean {
    return id.length > 0 && id.length <= ID_LIMIT && /^[A-Za-z0-9_./-]+$/.test(id);
}

function isNear(n: number | undefined): n is number {
    return typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < FAR;
}

function round(n: number): number {
    return Math.round(n * 10) / 10;
}

export interface PresenceOptions {
    /** The store to keep current (default: the page's own). */
    store?: CorePresenceStore;
    /** How another page joins the engine this session talks to, or null. */
    link?: (session: CoreSession) => PresenceLink | null;
    /** Where the person's name and colour are kept (default: localStorage). */
    storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

/**
 * Keep a presence store for a session: say this page's person to the others
 * whenever it changes (at most every {@link PRESENCE_EVERY_MS}), and follow
 * the others. Returns the function that stops it.
 */
export function attachCorePresence(session: CoreSession, options: PresenceOptions = {}): () => void {
    const store = options.store ?? useCorePresence;
    const own = readOwnSettings(options.storage);
    let detached = false;
    let lastSaid = '';
    let lastAt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const say = () => {
        timer = null;
        if (detached || session.status !== 'live') return;
        const fields = presenceFields(store.getState().self);
        if (fields === lastSaid) return;
        lastSaid = fields;
        lastAt = Date.now();
        void session.here(fields).then((answer) => {
            // Refused (too fast for the engine, say): said again with what is newest.
            if (!answer.ok && !answer.gone && lastSaid === fields) {
                lastSaid = '';
                soon();
            }
        });
    };
    const soon = () => {
        if (detached || timer) return;
        const wait = Math.max(0, lastAt + PRESENCE_EVERY_MS - Date.now());
        timer = setTimeout(say, wait);
    };
    const change = (patch: Partial<PeerPresence>) => {
        if (detached) return;
        store.setState((state) => ({ self: { ...state.self, ...patch, lastSeen: Date.now() } }));
        soon();
    };

    const upsert = (peer: PeerPresence) => {
        store.setState((state) => {
            const at = state.peers.findIndex((p) => p.peerId === peer.peerId);
            if (at < 0) return { peers: [...state.peers, peer] };
            const peers = state.peers.slice();
            peers[at] = peer;
            return { peers };
        });
    };

    const live = async () => {
        lastSaid = '';
        store.setState({ active: true, peers: [], link: options.link?.(session) ?? null });
        const who = await session.who();
        if (detached || !who) return;
        if (who.you) store.setState((state) => ({ self: { ...state.self, peerId: who.you } }));
        for (const { client, fields } of who.here) upsert(parsePresence(client, fields));
        soon();
    };

    store.setState((state) => ({
        self: { ...state.self, name: own.name, color: own.color, lastSeen: Date.now() },
        setCursor: (cursor: Position | null) => change({ cursor }),
        setSelection: (selection: string[]) => change({ selection }),
        setViewNode: (viewNodeId: string | null) => change({ viewNodeId }),
        setName: (name: string) => {
            const clean = cleanName(name);
            const self = store.getState().self;
            // An emptied field keeps the name the others know until a new one is typed.
            if (!clean) return;
            writeOwnSettings({ name: clean, color: self.color }, options.storage);
            change({ name: clean });
        },
    }));

    const offs = [
        session.on('status', (status: CoreStatus) => {
            if (status === 'live') void live();
            else store.setState({ active: false, peers: [] });
        }),
        session.on('here', (client, fields) => upsert(parsePresence(client, fields))),
        session.on('gone', (client) => store.setState((state) => ({ peers: state.peers.filter((p) => p.peerId !== client) }))),
    ];
    if (session.status === 'live') void live();

    return () => {
        detached = true;
        if (timer) clearTimeout(timer);
        for (const off of offs) off();
        const idle = () => {};
        store.setState({ active: false, peers: [], link: null, setCursor: idle, setSelection: idle, setViewNode: idle, setName: idle });
    };
}

/**
 * How another page joins the engine this page is on: in a browser, this very
 * page (it holds the engine's address and word); in the desktop app, which has
 * no address a browser opens, the engine's own canvas at its door.
 */
export function pageLink(session: CoreSession, location: { origin: string; pathname: string; search: string } | null, desktop: boolean): PresenceLink | null {
    const { url, word } = session.door();
    if (!word) return null;
    if (desktop || !location || !/^https?:/.test(location.origin)) {
        const door = url.replace(/^ws:/, 'http:');
        return { url: `${door}/#${encodeURIComponent(word)}`, kind: 'canvas' };
    }
    const query = new URLSearchParams(location.search);
    query.set('core', '1');
    query.set('engine', url.replace(/^ws:\/\//, ''));
    query.delete('desktop');
    return { url: `${location.origin}${location.pathname}?${query.toString()}#${encodeURIComponent(word)}`, kind: 'page' };
}
