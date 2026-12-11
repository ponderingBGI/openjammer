/**
 * A patch edited together by two people on two computers, directly between
 * their two pages.
 *
 * Each person runs their own engine on their own copy of the patch and hears
 * it on their own machine. Their pages are joined by one data channel
 * (`coreRemoteChannel.ts`), and each page relays between the channel and its
 * own engine, through the gate of `coreRemoteRelay.ts`:
 *
 * - out: the page says `sync` to its engine and sends the other page every
 *   `stamped` and `layout stamped` line its engine says, the `missing` blobs
 *   its engine lacks, and its person's presence;
 * - in: an edit of theirs is said to this engine as `merge` or `layout merge`,
 *   their presence as `here ... remote=yes`, and the bytes of a blob this
 *   engine said it lacks as `blob` pieces. Nothing else they send reaches the
 *   engine: they can edit the patch, and cannot stop the engine, change its
 *   devices or mute, scan for plugins, open an editor, keep bytes, or write a
 *   kind's files. Nor can they touch a node that runs a worker here (a
 *   generator, which reaches the network with this computer's keys and
 *   plan): an edit that adds one, swaps one in, or sets, wires into,
 *   unwires or swaps one is not given to the engine, and their page is told
 *   (`hostOnly` in `coreRemoteRelay.ts`).
 *
 * The link talks to the engine over a second connection of its own, not the
 * page's: the engine passes a merged edit on as `op` lines to every other
 * client, so the page's own session hears the other person's edits as made
 * elsewhere (its undo is guarded against them), its queue of answers is not
 * held up by a burst of merges, and when the link ends, closing that one
 * connection takes the other person's presence away (`gone`) from every page
 * on the engine.
 *
 * Limits, per link:
 * - their history (what they send before `synced`): at most {@link HISTORY_LIMIT} edits;
 * - their live edits: {@link EDITS_PER_SECOND} a second, in bursts of up to
 *   {@link EDIT_BURST}; more are dropped and counted;
 * - their presence: said on at most every {@link PRESENCE_EVERY_MS} ms, the newest kept;
 * - blobs they ask for before the link is made: at most {@link EARLY_ASKS}, served once it is;
 * - bytes they send: only of blobs this engine said `missing`, in order, at most
 *   {@link BLOB_BYTES_IN} in all (the engine's own limit for one blob);
 * - blobs this side asks for: each at most {@link BLOB_ASKS} times, again when
 *   nothing came of the last ask after a while or this engine refused the bytes;
 * - bytes this side sends: each blob at most {@link BLOB_SENDS} times, at most
 *   {@link BLOB_BYTES_OUT} in all.
 */

import type { PeerPresence } from '../collab/types';
import { CoreSession, type SocketFactory } from './CoreSession';
import { parseMissingLine } from './coreLive';
import type { CorePresenceStore } from './corePresenceStore';
import { useCorePresence } from './corePresenceStore';
import { RtcLink, type PeerChannel, type RtcLinkOptions } from './coreRemoteChannel';
import {
    LIMITS,
    LINK_VERSION,
    engineLine,
    heldKind,
    hostOnly,
    kindBrought,
    opTarget,
    parseStamped,
    printPeerMessage,
    printStamp,
    printStamped,
    readPeerMessage,
    stampKey,
    type DropReason,
    type HostOnly,
    type PeerMessage,
} from './coreRemoteRelay';
import { useCoreRemote, writeRemoteSettings, type CoreRemoteStore, type RemoteStatus } from './coreRemoteStore';

/** The most edits of their history the link takes before `synced`. */
export const HISTORY_LIMIT = 100_000;
/** Their live edits a second, and the burst. */
export const EDITS_PER_SECOND = 200;
export const EDIT_BURST = 2000;
/** The least time between two presence lines said on, either way. */
export const PRESENCE_EVERY_MS = 60;
/** Bytes of blobs taken from them, in all. */
export const BLOB_BYTES_IN = LIMITS.blob;
/** Bytes of blobs sent to them, in all, and how often one blob is sent. */
export const BLOB_BYTES_OUT = 1024 * 1024 * 1024;
export const BLOB_SENDS = 3;
/** How old the kinds may be before a held edit asks for them again (a pin made meanwhile). */
const KINDS_FRESH_MS = 2000;
/** The most blobs they may ask for before the link is made; each is served once it is. */
export const EARLY_ASKS = 1024;
/** How often this side asks for one blob, and how long it waits for a first piece before it asks again. */
export const BLOB_ASKS = 3;
const ASK_AGAIN_MS = 30_000;

/** Why the two copies cannot be linked: they share no edit. */
export const UNRELATED = 'These are two different patches: they share no edit, so linking them would put the nodes of each into the other. To work together, one of you sends the other the patch with its log (song.oj and song.oj.log beside it), and you both open that.';

/** What the link tells whoever shows it. */
export interface LinkState {
    status: Extract<RemoteStatus, 'connecting' | 'linked' | 'lost' | 'refused'>;
    detail: string | null;
    peerName: string | null;
    held: Array<{ kind: string; count: number }>;
    dropped: Partial<Record<DropReason, number>>;
    received: number;
    sent: number;
    /** Edits of this side that could not be sent: a character or a length the link does not carry. */
    unsent: number;
    /** Edits of this side their engine was not given: only they may make them (a generator of theirs). */
    notTaken: number;
}

export interface RemoteLinkOptions {
    /** This page's engine: its door and word (`CoreSession.door`). */
    door: { url: string; word: string };
    /** The channel to the other page, open. */
    channel: PeerChannel;
    /** How to open a socket (a test hands in Node's). */
    socket?: SocketFactory;
    /** This page's person, and a way to hear when they change. */
    self: () => PeerPresence;
    onSelf?: (listener: () => void) => () => void;
    /** Whether to hold back edits that bring in a kind not shipped or pinned (read as each edit comes). */
    hold: () => boolean;
    /** Told whenever the state changes. */
    onState?: (state: LinkState) => void;
    /** How long to wait for a first piece of a blob before asking again (a test makes it short). */
    askAgainMs?: number;
}

/** A link between this page's engine and one page on another computer. */
export class RemoteLink {
    private readonly options: RemoteLinkOptions;
    private readonly session: CoreSession;
    private readonly channel: PeerChannel;
    private state: LinkState = { status: 'connecting', detail: null, peerName: null, held: [], dropped: {}, received: 0, sent: 0, unsent: 0, notTaken: 0 };
    private ended = false;
    /**
     * Every edit seen either way, by document and stamp, as written: an edit
     * seen again is skipped, one with a stamp taken is dropped. The patch and
     * the layout keep their logs with clocks of their own, so the same stamp
     * can name one edit of each.
     */
    private readonly known = new Map<string, string>();
    /** The stamps of this engine's patch history, and of theirs, to see whether the two share any. */
    private readonly ourStamps = new Set<string>();
    private readonly theirStamps = new Set<string>();
    private ourHistoryDone = false;
    private theirHistoryDone = false;
    private decided = false;
    private history: Array<Extract<PeerMessage, { type: 'edit' }>> = [];
    private historyCount = 0;
    /** Their edits held back, by kind, in the order they came. */
    private readonly heldEdits = new Map<string, Array<Extract<PeerMessage, { type: 'edit' }>>>();
    private readonly allowed = new Set<string>();
    /** Their nodes whose kind is held back, by id: what they write on one waits with it. */
    private readonly heldNodes = new Map<string, string>();
    /** The stamps of this side's edits sent to them, and of those they said they did not take. */
    private readonly sentStamps = new Set<string>();
    private readonly notTaken = new Set<string>();
    private kindsAt = 0;
    /** One thing at a time is said to the engine, in the order it came. */
    private queue: Promise<void> = Promise.resolve();
    private tokens = EDIT_BURST;
    private tokensAt = Date.now();
    /** Blobs this engine said it lacks, with what has come of each; asked once the link is made. */
    private readonly lacking = new Map<string, Lacking>();
    /** Blobs they asked for before the link was made, served once it is. */
    private readonly earlyAsks = new Set<string>();
    private bytesIn = 0;
    private bytesOut = 0;
    private readonly sends = new Map<string, number>();
    private theirPresence: string | null = null;
    private presenceTimer: ReturnType<typeof setTimeout> | null = null;
    private presenceAt = 0;
    private ownPresence: string | null = null;
    private ownTimer: ReturnType<typeof setTimeout> | null = null;
    private ownAt = 0;
    private readonly offs: Array<() => void> = [];

    constructor(options: RemoteLinkOptions) {
        this.options = options;
        this.channel = options.channel;
        this.session = new CoreSession({ url: options.door.url, word: options.door.word, socket: options.socket, reconnect: false });
    }

    /** What the link stands at now. */
    get current(): LinkState {
        return this.state;
    }

    private set(patch: Partial<LinkState>): void {
        this.state = { ...this.state, ...patch };
        this.options.onState?.(this.state);
    }

    /** Count a message of theirs that was dropped. */
    private dropped(reason: DropReason): void {
        this.set({ dropped: { ...this.state.dropped, [reason]: (this.state.dropped[reason] ?? 0) + 1 } });
    }

    private send(message: PeerMessage): void {
        if (!this.ended) this.channel.send(printPeerMessage(message));
    }

    /** Join the engine, start the merge log, and send this side's history. */
    async start(): Promise<void> {
        this.channel.onmessage = (data) => this.hear(data);
        this.channel.onclose = () => this.end('lost', this.state.status === 'linked' || this.state.peerName ? `The link to ${this.state.peerName ?? 'them'} was lost.` : 'The link was lost.');
        this.send({ type: 'hello', version: LINK_VERSION });
        this.offs.push(
            this.session.on('stamped', (line) => this.ours(line, false)),
            this.session.on('layoutStamped', (line) => this.ours(line, true)),
            this.session.on('missing', (rest) => this.lack(rest)),
            this.session.on('status', (status) => {
                if (status === 'closed' || status === 'retrying') this.end('lost', 'This page lost its engine, so the link ended.');
            }),
        );
        try {
            // The kinds are read with the patch, for the trust rule.
            await this.session.connect();
        } catch (error) {
            this.end('lost', `The link could not join this engine: ${error instanceof Error ? error.message : String(error)}`);
            return;
        }
        this.kindsAt = Date.now();
        const synced = await this.session.request('sync');
        if (this.ended) return;
        if (!synced.ok) {
            this.end('lost', `This engine would not keep a merge log: ${synced.reasons.join('; ') || 'it refused'}`);
            return;
        }
        this.ourHistoryDone = true;
        this.send({ type: 'synced' });
        this.decide();
        this.offs.push(this.options.onSelf?.(() => this.sayOwnPresence()) ?? (() => {}));
        this.sayOwnPresence();
    }

    /** An edit this engine said: sent to them, as written from what was parsed. */
    private ours(line: string, layout: boolean): void {
        const edit = parseStamped(line);
        const written = edit ? printStamped(edit) : '';
        if (!edit || new TextEncoder().encode(written).length > LIMITS.edit) {
            // Their page would drop it (a line separator in a text, say): this side says so instead.
            this.set({ unsent: this.state.unsent + 1 });
            return;
        }
        this.known.set(editKey(layout, edit), written);
        if (!layout) this.sentStamps.add(stampKey(edit));
        if (!layout && !this.ourHistoryDone) this.ourStamps.add(stampKey(edit));
        this.send({ type: 'edit', layout, edit });
        this.set({ sent: this.state.sent + 1 });
    }

    /**
     * This engine lacks a blob's bytes: ask them, once. Before the link is
     * made they would not serve it (the engine says what it lacks in its
     * answer to `sync`, before this side's `synced`), so it is asked when
     * the link is made.
     */
    private lack(rest: string): void {
        const missing = parseMissingLine(rest);
        if (!missing || this.lacking.has(missing.hash)) return;
        this.lacking.set(missing.hash, { asked: false, size: null, got: 0, round: 0, tries: 0, timer: null });
        this.ask();
    }

    /**
     * Ask them for every blob this engine lacks that is not being asked for,
     * once the link is made. Each blob is asked for at most {@link BLOB_ASKS}
     * times: when no piece came after a while (their copy may lack it too,
     * and get it later), or when this engine refused the bytes, it is asked
     * for again from the start.
     */
    private ask(): void {
        if (!this.decided || this.ended) return;
        for (const [hash, lacking] of this.lacking) {
            if (lacking.asked || lacking.tries >= BLOB_ASKS) continue;
            lacking.asked = true;
            lacking.tries++;
            this.send({ type: 'missing', hash });
            if (lacking.timer) clearTimeout(lacking.timer);
            const round = lacking.round;
            lacking.timer = setTimeout(() => {
                lacking.timer = null;
                if (this.lacking.get(hash) !== lacking || lacking.round !== round || lacking.got > 0) return;
                lacking.asked = false;
                this.ask();
            }, this.options.askAgainMs ?? ASK_AGAIN_MS);
        }
    }

    private hear(data: unknown): void {
        if (this.ended) return;
        const reading = readPeerMessage(data);
        if (!reading.ok) {
            this.dropped(reading.reason);
            return;
        }
        const message = reading.message;
        switch (message.type) {
            case 'hello':
                if (message.version !== LINK_VERSION) this.end('refused', `Their Openjammer links in another way (version ${message.version}, this one ${LINK_VERSION}): update the older one.`);
                return;
            case 'edit':
                if (this.theirHistoryDone && !this.take()) {
                    this.dropped('rate');
                    return;
                }
                if (!this.decided) {
                    // Kept until both histories are in; what came before their `synced` is their history.
                    if (++this.historyCount > HISTORY_LIMIT) {
                        this.dropped('rate');
                        return;
                    }
                    if (!message.layout && !this.theirHistoryDone) this.theirStamps.add(stampKey(message.edit));
                    this.history.push(message);
                    return;
                }
                this.theirs(message);
                return;
            case 'synced':
                this.theirHistoryDone = true;
                this.decide();
                return;
            case 'here':
                this.set({ peerName: message.presence.name });
                this.theirPresence = engineLine(message);
                this.sayTheirPresence();
                return;
            case 'missing':
                if (this.decided) this.serve(message.hash);
                else if (!this.earlyAsks.has(message.hash) && this.earlyAsks.size >= EARLY_ASKS) this.dropped('blob');
                // Served only if the link is made; nothing is fetched before.
                else this.earlyAsks.add(message.hash);
                return;
            case 'refused': {
                // Counted once, and only for an edit this side sent them.
                const stamp = printStamp(message.stamp);
                if (!this.sentStamps.has(stamp) || this.notTaken.has(stamp)) return;
                this.notTaken.add(stamp);
                this.set({ notTaken: this.notTaken.size });
                return;
            }
            case 'blob':
                this.piece(message);
                return;
            case 'bye':
                this.end('lost', `${this.state.peerName ?? 'They'} left.`);
                return;
        }
    }

    /** A token for one live edit of theirs. */
    private take(): boolean {
        const now = Date.now();
        this.tokens = Math.min(EDIT_BURST, this.tokens + ((now - this.tokensAt) / 1000) * EDITS_PER_SECOND);
        this.tokensAt = now;
        if (this.tokens < 1) return false;
        this.tokens -= 1;
        return true;
    }

    /** Once both histories are in: link the two copies, or refuse two that share nothing. */
    private decide(): void {
        if (this.decided || !this.ourHistoryDone || !this.theirHistoryDone || this.ended) return;
        const shared = [...this.theirStamps].some((stamp) => this.ourStamps.has(stamp));
        if (this.ourStamps.size > 0 && this.theirStamps.size > 0 && !shared) {
            this.end('refused', UNRELATED);
            return;
        }
        this.decided = true;
        this.set({ status: 'linked' });
        const history = this.history;
        this.history = [];
        for (const message of history) this.theirs(message);
        this.ask();
        const asks = [...this.earlyAsks];
        this.earlyAsks.clear();
        for (const hash of asks) this.serve(hash);
        this.sayTheirPresence();
    }

    /** One edit of theirs: skipped when seen, held when it brings in a kind not let in, else merged. */
    private theirs(message: Extract<PeerMessage, { type: 'edit' }>): void {
        const key = editKey(message.layout, message.edit);
        const written = printStamped(message.edit);
        const seen = this.known.get(key);
        if (seen !== undefined) {
            if (seen !== written) this.dropped('stamp');
            return;
        }
        this.later(async () => {
            const refusal = await this.judge(message);
            // A write on a node of theirs that waits for its kind to be let through waits with it.
            const waiting = refusal === 'dormant' ? this.heldNodes.get(opTarget(message.edit.op)?.id ?? '') : undefined;
            if (waiting) {
                this.hold(waiting, message);
                return;
            }
            if (refusal) {
                this.refuse(message, refusal);
                return;
            }
            if (this.held(message) && Date.now() - this.kindsAt > KINDS_FRESH_MS) {
                // A pin made since the kinds were read lets it pass.
                this.kindsAt = Date.now();
                await this.session.loadKinds();
            }
            const kind = this.held(message);
            if (kind) {
                this.heldNodes.set(opTarget(message.edit.op)!.id, kind);
                this.hold(kind, message);
                return;
            }
            await this.merge(message);
        });
    }

    private hold(kind: string, message: Extract<PeerMessage, { type: 'edit' }>): void {
        const key = editKey(message.layout, message.edit);
        const list = this.heldEdits.get(kind) ?? [];
        if (list.some((other) => editKey(other.layout, other.edit) === key)) return;
        list.push(message);
        this.heldEdits.set(kind, list);
        this.set({ held: this.heldList() });
    }

    /**
     * Whether an edit of theirs is this side's person's alone (`hostOnly`),
     * on this engine's patch as it is now: every edit said before it has been
     * answered, and the engine tells this connection each op it makes. The
     * kinds are read again when the edit names one or a port they did not
     * list, and the inside of a kind made of a patch is read once.
     */
    private async judge(message: Extract<PeerMessage, { type: 'edit' }>): Promise<HostOnly | null> {
        if (message.layout) return null;
        const op = message.edit.op;
        const target = opTarget(op);
        const brought = kindBrought(message.edit);
        const node = target ? this.session.patch.nodes.get(target.id) : undefined;
        // The kinds as read may lack a kind added since, or a port shown since (a plugin's, say).
        const kind = brought ?? node?.kind;
        const listed = kind === undefined ? undefined : this.session.kinds.get(kind);
        const ports = op.op === 'node' ? op.sets.map(([port]) => port) : target?.port ? [target.port] : [];
        const unknown = kind !== undefined && (!listed || ports.some((name) => !listed.in.some((port) => port.name === name)));
        if (unknown && Date.now() - this.kindsAt > KINDS_FRESH_MS) {
            this.kindsAt = Date.now();
            await this.session.loadKinds();
        }
        for (const kind of [brought, node?.kind]) if (kind) await this.readInsides(kind, new Set());
        return hostOnly(message, { patch: this.session.patch, kinds: this.session.kinds, insides: this.session.insides });
    }

    /** Read the inside of a kind made of a patch, and of the kinds made of a patch in it, that this session has not read. */
    private async readInsides(kind: string, seen: Set<string>): Promise<void> {
        if (!this.session.kinds.get(kind)?.patch || seen.has(kind)) return;
        seen.add(kind);
        const inside = this.session.insides.get(kind) ?? (await this.session.readInside(kind));
        for (const node of inside?.patch.nodes.values() ?? []) await this.readInsides(node.kind, seen);
    }

    /** Keep an edit of theirs from the engine for good, and tell them when it touches a worker. */
    private refuse(message: Extract<PeerMessage, { type: 'edit' }>, why: HostOnly): void {
        this.known.set(editKey(message.layout, message.edit), printStamped(message.edit));
        this.dropped('host-only');
        if (why === 'worker') this.send({ type: 'refused', stamp: message.edit.stamp, why: 'host-only' });
    }

    private held(message: Extract<PeerMessage, { type: 'edit' }>): string | null {
        return heldKind(message, this.session.kinds, { hold: this.options.hold(), allowed: this.allowed });
    }

    private heldList(): Array<{ kind: string; count: number }> {
        return [...this.heldEdits].map(([kind, list]) => ({ kind, count: list.length }));
    }

    private async merge(message: Extract<PeerMessage, { type: 'edit' }>): Promise<void> {
        const key = editKey(message.layout, message.edit);
        const written = printStamped(message.edit);
        if (this.known.has(key)) return;
        // Judged again as it goes: a held edit let through meets the patch as it is now.
        const refusal = await this.judge(message);
        if (refusal) {
            this.refuse(message, refusal);
            return;
        }
        this.known.set(key, written);
        const line = engineLine(message);
        if (!line) return;
        const answer = await this.session.request(line);
        if (answer.ok) this.set({ received: this.state.received + 1 });
        // Not sent again: the engine refuses a merge it cannot read or log, and would refuse it
        // again. Linking anew sends both histories again, which merges what was missed.
        else if (!answer.gone) this.dropped('refused');
    }

    /** Let their held edits of a kind through, and every later one of that kind on this link. */
    letThrough(kind: string): void {
        this.allowed.add(kind);
        const list = this.heldEdits.get(kind) ?? [];
        this.heldEdits.delete(kind);
        for (const [id, held] of this.heldNodes) if (held === kind) this.heldNodes.delete(id);
        this.set({ held: this.heldList() });
        for (const message of list) this.later(() => this.merge(message));
    }

    /** Do something with the engine after what is already waiting. */
    private later(work: () => Promise<void>): void {
        this.queue = this.queue.then(() => (this.ended ? undefined : work())).catch(() => {});
    }

    /** Their presence, said on to this engine as a client of its own, at most every {@link PRESENCE_EVERY_MS}. */
    private sayTheirPresence(): void {
        if (this.presenceTimer || !this.decided) return;
        const wait = Math.max(0, this.presenceAt + PRESENCE_EVERY_MS - Date.now());
        this.presenceTimer = setTimeout(() => {
            this.presenceTimer = null;
            const line = this.theirPresence;
            this.theirPresence = null;
            if (!line || this.ended) return;
            this.presenceAt = Date.now();
            void this.session.request(line);
        }, wait);
    }

    /** This page's person, sent to them at most every {@link PRESENCE_EVERY_MS}. */
    private sayOwnPresence(): void {
        if (this.ownTimer || this.ended) return;
        const wait = Math.max(0, this.ownAt + PRESENCE_EVERY_MS - Date.now());
        this.ownTimer = setTimeout(() => {
            this.ownTimer = null;
            if (this.ended) return;
            const message: PeerMessage = { type: 'here', presence: this.options.self() };
            const line = printPeerMessage(message);
            if (line === this.ownPresence) return;
            this.ownPresence = line;
            this.ownAt = Date.now();
            this.send(message);
        }, wait);
    }

    /** A piece of a blob of theirs: only of one this engine lacks, in order, within the limit. */
    private piece(message: Extract<PeerMessage, { type: 'blob' }>): void {
        const hash = message.hash;
        const lacking = this.lacking.get(hash);
        const fits = this.bytesIn + message.bytes.length <= BLOB_BYTES_IN;
        const whole = lacking?.size !== null && lacking !== undefined && lacking.got >= lacking.size;
        if (!lacking?.asked || !fits || whole || message.offset !== lacking.got || (lacking.size !== null && lacking.size !== message.size)) {
            this.dropped('blob');
            return;
        }
        lacking.size = message.size;
        lacking.got += message.bytes.length;
        this.bytesIn += message.bytes.length;
        const last = lacking.got >= message.size;
        const round = lacking.round;
        const line = engineLine(message);
        if (!line) return;
        const current = () => this.lacking.get(hash) === lacking && lacking.round === round;
        this.later(async () => {
            // After a refused piece the engine has let the others go: they are not said.
            if (!current()) return;
            const answer = await this.session.request(line);
            if (!current() || answer.gone) return;
            if (!answer.ok) {
                // The engine let the bytes go (they did not match, or could not be written): ask from the start.
                this.dropped('refused');
                lacking.round++;
                lacking.got = 0;
                lacking.size = null;
                lacking.asked = false;
                this.ask();
                return;
            }
            // Asked for no more once the engine has taken the last piece.
            if (last) {
                if (lacking.timer) clearTimeout(lacking.timer);
                this.lacking.delete(hash);
            }
        });
    }

    /** They lack a blob this patch names: send its bytes, when this engine gives them. */
    private serve(hash: string): void {
        const times = this.sends.get(hash) ?? 0;
        if (times >= BLOB_SENDS) {
            this.dropped('blob');
            return;
        }
        this.sends.set(hash, times + 1);
        this.later(async () => {
            // The engine gives only bytes the patch names.
            const answer = await this.session.request(`fetch ${hash}`);
            if (!answer.ok) return;
            for (const line of answer.lines) {
                if (line.head !== 'blob') continue;
                // The engine's pieces are larger than the link's: they are cut again.
                const parsed = engineBlob(line.rest);
                if (!parsed || parsed.hash !== hash) continue;
                for (let at = 0; at < parsed.bytes.length || (parsed.size === 0 && at === 0); at += LIMITS.piece) {
                    const bytes = parsed.bytes.subarray(at, at + LIMITS.piece);
                    if (this.bytesOut + bytes.length > BLOB_BYTES_OUT || this.ended) return;
                    this.bytesOut += bytes.length;
                    await this.channel.drain();
                    this.send({ type: 'blob', hash, size: parsed.size, offset: parsed.offset + at, bytes });
                    if (parsed.size === 0) break;
                }
            }
        });
    }

    /** End the link: say so to them, let go of the engine (their presence goes with it). */
    end(status: 'lost' | 'refused' = 'lost', detail: string | null = null): void {
        if (this.ended) return;
        try {
            this.channel.send(printPeerMessage({ type: 'bye' }));
        } catch {
            // Already closed.
        }
        this.ended = true;
        for (const off of this.offs.splice(0)) off();
        if (this.presenceTimer) clearTimeout(this.presenceTimer);
        if (this.ownTimer) clearTimeout(this.ownTimer);
        for (const lacking of this.lacking.values()) if (lacking.timer) clearTimeout(lacking.timer);
        this.channel.onmessage = null;
        this.channel.onclose = null;
        this.channel.close();
        this.session.close();
        this.set({ status, detail });
    }
}

/** A blob this engine lacks: whether it is asked for, what has come of it, and how often it was asked for. */
interface Lacking {
    asked: boolean;
    size: number | null;
    got: number;
    /** Counts the starts from nothing: a piece said for an earlier one is not said. */
    round: number;
    tries: number;
    timer: ReturnType<typeof setTimeout> | null;
}

/** An edit's key in what the link has seen: the document it is of, and its stamp. */
function editKey(layout: boolean, edit: Extract<PeerMessage, { type: 'edit' }>['edit']): string {
    return `${layout ? 'layout' : 'patch'} ${stampKey(edit)}`;
}

/** A `blob` line of the engine (pieces of up to 384 KiB), read for sending on in smaller pieces. */
function engineBlob(rest: string): Extract<PeerMessage, { type: 'blob' }> | null {
    const [hash, size, offset, text] = rest.split(' ');
    if (!hash || !/^[0-9a-f]{64}$/.test(hash) || !size || !offset) return null;
    try {
        const binary = atob(text ?? '');
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return { type: 'blob', hash, size: Number(size), offset: Number(offset), bytes };
    } catch {
        return null;
    }
}

export interface AttachRemoteOptions {
    store?: CoreRemoteStore;
    presence?: CorePresenceStore;
    socket?: SocketFactory;
    /** Make one attempt at a channel (a test hands in a fake). */
    makeLink?: () => Pick<RtcLink, 'invite' | 'accept' | 'join' | 'close' | 'open'>;
    rtc?: RtcLinkOptions;
    storage?: Pick<Storage, 'setItem'> | null;
}

/**
 * Give the remote store its actions for a session: invite or join, take the
 * answer, leave, let a kind through, and the setting. Returns the function
 * that ends any link and takes the actions away.
 */
export function attachCoreRemote(session: CoreSession, options: AttachRemoteOptions = {}): () => void {
    const store = options.store ?? useCoreRemote;
    const presence = options.presence ?? useCorePresence;
    const makeLink = options.makeLink ?? (() => new RtcLink(options.rtc));
    let attempt: ReturnType<typeof makeLink> | null = null;
    let link: RemoteLink | null = null;
    let generation = 0;

    const reset = () => {
        generation++;
        attempt?.close();
        attempt = null;
        link?.end('lost', null);
        link = null;
    };
    const fail = (error: unknown, mine: number) => {
        if (mine !== generation) return;
        store.setState({ status: 'refused', detail: error instanceof Error ? error.message : String(error) });
    };
    /** Once the channel opens, link it to this engine. */
    const whenOpen = (current: NonNullable<typeof attempt>, mine: number) => {
        void current.open.then(
            (channel) => {
                if (mine !== generation) {
                    channel.close();
                    return;
                }
                store.setState({ status: 'connecting', detail: null, invitation: '', answer: '' });
                link = new RemoteLink({
                    door: session.door(),
                    channel,
                    socket: options.socket,
                    self: () => presence.getState().self,
                    onSelf: (listener) => presence.subscribe((state, before) => {
                        if (state.self !== before.self) listener();
                    }),
                    hold: () => store.getState().settings.holdUnpinnedKinds,
                    onState: (state) => {
                        if (mine !== generation) return;
                        store.setState({ ...state });
                    },
                });
                void link.start();
            },
            (error: unknown) => fail(error, mine),
        );
    };
    const fresh = () => ({ detail: null, invitation: '', answer: '', peerName: null, held: [], dropped: {}, received: 0, sent: 0, unsent: 0, notTaken: 0 });

    store.setState({
        invite: async () => {
            reset();
            const mine = generation;
            const current = makeLink();
            attempt = current;
            store.setState({ ...fresh(), status: 'inviting' });
            try {
                const invitation = await current.invite();
                if (mine !== generation) return;
                store.setState({ invitation });
                whenOpen(current, mine);
            } catch (error) {
                fail(error, mine);
            }
        },
        acceptAnswer: async (answer: string) => {
            const current = attempt;
            const mine = generation;
            if (!current) return;
            try {
                await current.accept(answer);
            } catch (error) {
                // A wrong paste can be put right: the invitation still stands.
                if (mine === generation) store.setState({ detail: error instanceof Error ? error.message : String(error) });
            }
        },
        join: async (invitation: string) => {
            reset();
            const mine = generation;
            const current = makeLink();
            attempt = current;
            store.setState({ ...fresh(), status: 'answering' });
            try {
                const answer = await current.join(invitation);
                if (mine !== generation) return;
                store.setState({ answer });
                whenOpen(current, mine);
            } catch (error) {
                if (mine !== generation) return;
                // The pasted text was not an invitation: back to the start, saying why.
                attempt?.close();
                attempt = null;
                store.setState({ status: 'off', detail: error instanceof Error ? error.message : String(error) });
            }
        },
        leave: () => {
            reset();
            store.setState({ ...fresh(), status: 'off' });
        },
        letThrough: (kind: string) => link?.letThrough(kind),
        setHoldUnpinnedKinds: (on: boolean) => {
            const settings = { ...store.getState().settings, holdUnpinnedKinds: on };
            writeRemoteSettings(settings, options.storage);
            store.setState({ settings });
        },
    });

    return () => {
        reset();
        const idle = async () => {};
        store.setState({ ...fresh(), status: 'off', invite: idle, acceptAnswer: idle, join: idle, leave: () => {}, letThrough: () => {}, setHoldUnpinnedKinds: () => {} });
    };
}
