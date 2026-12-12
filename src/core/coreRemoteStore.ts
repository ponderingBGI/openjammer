/**
 * The link of this page's patch to a page on another computer, as the
 * collaboration control shows it: where the link stands, who it is with, the
 * edits of theirs held back, and the messages of theirs dropped. Kept current
 * by `coreRemote.ts`; a leaf of types and a store, like `corePresenceStore.ts`.
 *
 * One setting lives here: {@link RemoteSettings.holdUnpinnedKinds}, on unless
 * the person turned it off, kept in this browser.
 */

import { create, type StoreApi, type UseBoundStore } from 'zustand';
import type { DropReason } from './coreRemoteRelay';

/** Where this browser keeps the link's setting. */
export const REMOTE_SETTINGS_KEY = 'openjammer:core-remote';

/**
 * Where the link stands.
 * - `off`: no link.
 * - `inviting`: an invitation was made; waiting for their answer.
 * - `answering`: their invitation was taken; waiting for them to paste the answer.
 * - `connecting`: the channel is open, and the two copies are being compared.
 * - `linked`: edits go both ways.
 * - `lost`: the link ended (they left, the channel closed, an engine went away).
 * - `refused`: the two copies cannot be linked, or the link could not be made.
 */
export type RemoteStatus = 'off' | 'inviting' | 'answering' | 'connecting' | 'linked' | 'lost' | 'refused';

export interface RemoteSettings {
    /**
     * Hold back an edit from the other computer that adds a node of a kind, or
     * gives a node a kind, which is neither shipped with Openjammer nor pinned
     * by this patch, until the person here lets that kind through. On by default.
     */
    holdUnpinnedKinds: boolean;
}

export interface CoreRemoteState {
    status: RemoteStatus;
    /** What happened, in words, for `lost` and `refused` (and a handshake that failed). */
    detail: string | null;
    /** The invitation this page made, to send. */
    invitation: string;
    /** The answer this page made to their invitation, to send back. */
    answer: string;
    /** Their name, as their page says it (read as a stranger's). */
    peerName: string | null;
    /** Their edits held back, by kind, with how many. */
    held: Array<{ kind: string; count: number }>;
    /** Messages of theirs dropped, by why. */
    dropped: Partial<Record<DropReason, number>>;
    /** Edits taken from them, and edits of this side sent to them. */
    received: number;
    sent: number;
    /** Edits of this side that could not be sent: a character or a length the link does not carry. */
    unsent: number;
    /** Edits of this side their engine was not given: only they may change a generator of theirs. */
    notTaken: number;
    settings: RemoteSettings;
    /** Make an invitation to send. */
    invite: () => Promise<void>;
    /** Take their answer to this page's invitation. */
    acceptAnswer: (answer: string) => Promise<void>;
    /** Take their invitation, and make the answer to send back. */
    join: (invitation: string) => Promise<void>;
    /** End the link, or the attempt. */
    leave: () => void;
    /** Let their held edits of a kind through, and their later ones, for this link. */
    letThrough: (kind: string) => void;
    setHoldUnpinnedKinds: (on: boolean) => void;
}

export type CoreRemoteStore = UseBoundStore<StoreApi<CoreRemoteState>>;

/** The setting as this browser keeps it: on unless turned off. */
export function readRemoteSettings(storage: Pick<Storage, 'getItem'> | null = safeStorage()): RemoteSettings {
    try {
        const read: unknown = JSON.parse(storage?.getItem(REMOTE_SETTINGS_KEY) ?? '{}');
        const hold = typeof read === 'object' && read !== null ? (read as { holdUnpinnedKinds?: unknown }).holdUnpinnedKinds : undefined;
        return { holdUnpinnedKinds: hold !== false };
    } catch {
        return { holdUnpinnedKinds: true };
    }
}

export function writeRemoteSettings(settings: RemoteSettings, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
    try {
        storage?.setItem(REMOTE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
        // Private mode or full: the setting lasts as long as the page.
    }
}

function safeStorage(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

/** How many messages of theirs the link dropped, whatever the reason; what this engine refused is counted apart. */
export function droppedCount(dropped: Partial<Record<DropReason, number>>): number {
    return Object.entries(dropped).reduce((sum, [reason, n]) => (reason === 'refused' ? sum : sum + (n ?? 0)), 0);
}

/** A store of its own (a test holds two); the page uses {@link useCoreRemote}. */
export function createCoreRemoteStore(storage: Pick<Storage, 'getItem'> | null = safeStorage()): CoreRemoteStore {
    const idle = async () => {};
    return create<CoreRemoteState>(() => ({
        status: 'off',
        detail: null,
        invitation: '',
        answer: '',
        peerName: null,
        held: [],
        dropped: {},
        received: 0,
        sent: 0,
        unsent: 0,
        notTaken: 0,
        settings: readRemoteSettings(storage),
        // Until a session is attached there is no engine to link.
        invite: idle,
        acceptAnswer: idle,
        join: idle,
        leave: () => {},
        letThrough: () => {},
        setHoldUnpinnedKinds: () => {},
    }));
}

/** The page's link across computers. */
export const useCoreRemote: CoreRemoteStore = createCoreRemoteStore();
