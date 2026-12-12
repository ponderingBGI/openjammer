/**
 * Who is on the engine with this page: the people of the other pages connected
 * to the same `oj serve`, as the engine relays them (`here`, `gone`), and this
 * page's own name and colour. What the canvas overlay and the collaboration
 * control read on the core; `corePresence.ts` keeps it current.
 *
 * Presence is not the patch: nothing here is written to the patch, its layout
 * or any file. The name and colour a person picks are kept in this browser's
 * local settings, so the next page they open is them again.
 *
 * A leaf of types and a store, so components can import it without pulling the
 * session into a bundle that never runs on the core.
 */

import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { PEER_COLORS, type PeerPresence } from '../collab/types';
import type { Position } from '../engine/types';

/** Where the name and colour a person picked are kept in this browser. */
export const PRESENCE_SETTINGS_KEY = 'openjammer:core-presence';

/** The longest name shown, in characters. */
export const NAME_LIMIT = 40;

/** How another page joins this engine. */
export interface PresenceLink {
    /** The address to open in another window on this computer. */
    url: string;
    /**
     * `page`: this same page (the React app on the core) with the engine's word.
     * `canvas`: the engine's own canvas page, which the engine hands out at its
     * door (the desktop app has no address a browser could open).
     */
    kind: 'page' | 'canvas';
}

export interface CorePresenceState {
    /** True while this page is on an engine and shows itself to the others there. */
    active: boolean;
    /** This page's person: their name and colour, pointer, view and choice. */
    self: PeerPresence;
    /** The others on the engine who said who they are, in the order they came. */
    peers: PeerPresence[];
    /** How to bring another page onto this engine, when known. */
    link: PresenceLink | null;
    setCursor: (cursor: Position | null) => void;
    setSelection: (selection: string[]) => void;
    setViewNode: (viewNodeId: string | null) => void;
    setName: (name: string) => void;
}

export type CorePresenceStore = UseBoundStore<StoreApi<CorePresenceState>>;

/** A name as it may be shown and said: one line, no control characters, at most {@link NAME_LIMIT} characters. */
export function cleanName(name: string): string {
    // eslint-disable-next-line no-control-regex
    return [...name.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, NAME_LIMIT).join('');
}

/** A colour a person may be shown in: `#rrggbb` only, never anything a style could read otherwise. */
export function cleanColor(color: unknown): string | null {
    return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : null;
}

/** The name and colour this browser keeps for its person, made up and kept on first use. */
export function readOwnSettings(storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()): { name: string; color: string } {
    let kept: { name?: unknown; color?: unknown } = {};
    try {
        const read: unknown = JSON.parse(storage?.getItem(PRESENCE_SETTINGS_KEY) ?? '{}');
        // Anything but an object (`null`, a number) is as if nothing were kept.
        if (typeof read === 'object' && read !== null) kept = read;
    } catch {
        kept = {};
    }
    const name = typeof kept.name === 'string' && cleanName(kept.name) ? cleanName(kept.name) : `Player ${1 + Math.floor(Math.random() * 99)}`;
    const color = cleanColor(kept.color) ?? PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)]!;
    writeOwnSettings({ name, color }, storage);
    return { name, color };
}

/** Keep this browser's person's name and colour. */
export function writeOwnSettings(settings: { name: string; color: string }, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
    try {
        storage?.setItem(PRESENCE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
        // Private mode or full: the name lasts as long as the page.
    }
}

function safeStorage(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

/** A presence store of its own (a test holds two); the page uses {@link useCorePresence}. */
export function createCorePresenceStore(): CorePresenceStore {
    return create<CorePresenceState>(() => ({
        active: false,
        self: { peerId: 'self', name: '', color: PEER_COLORS[5]!, cursor: null, viewNodeId: null, selection: [], lastSeen: 0 },
        peers: [],
        link: null,
        // Until a session is attached nothing is said: the setters only keep what they are given.
        setCursor: () => {},
        setSelection: () => {},
        setViewNode: () => {},
        setName: () => {},
    }));
}

/** The page's presence on the engine. Empty and inactive when the switch is off. */
export const useCorePresence: CorePresenceStore = createCorePresenceStore();
