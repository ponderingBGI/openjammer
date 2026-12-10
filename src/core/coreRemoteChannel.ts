/**
 * The channel between two pages on two computers: one WebRTC data channel,
 * opened by pasting two texts, with no server of ours in between.
 *
 * One person makes an invitation (the offer of a connection, compressed and
 * written as text that fits any chat), the other pastes it and gets an answer
 * to send back, and the first pastes the answer. The candidates are gathered
 * before the text is made, so one text goes each way.
 *
 * To find a way through a home router, each page asks a public STUN server
 * what address it is seen at: the one the Loro path already used,
 * `stun.l.google.com:19302`. That server learns each page's public address,
 * and each side learns the other's, which is how two computers find each
 * other at all. No TURN server: when the two cannot reach each other
 * directly, the link is not made, and nothing is relayed through anyone.
 *
 * The data on the channel is the link's lines (`coreRemoteRelay.ts`), one per
 * message, as text. The channel is encrypted by WebRTC (DTLS) end to end.
 */

import { DEFAULT_ICE, waitForIce } from '../collab/transport/ManualWebRTCTransport';

/** The STUN server both pages ask for their own address, as the panel names it. */
export const STUN_SERVER = 'stun.l.google.com';

/** What a pasted invitation or answer may be, in characters: an SDP with its candidates fits easily. */
const CODE_LIMIT = 32 * 1024;
/** What it may unpack to. */
const SDP_LIMIT = 64 * 1024;

const PREFIX = { invite: 'oj-invite-1.', answer: 'oj-answer-1.' } as const;

/** The two texts that are pasted between the two people. */
export type CodeKind = keyof typeof PREFIX;

/** A channel to the other page: text in and out, one line a message. */
export interface PeerChannel {
    send(text: string): void;
    close(): void;
    onmessage: ((data: unknown) => void) | null;
    onclose: (() => void) | null;
    /** Resolves when there is room to send more (a large blob goes piece by piece). */
    drain(): Promise<void>;
}

function base64url(data: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unbase64url(text: string): Uint8Array | null {
    if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
    try {
        const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream, limit: number): Promise<Uint8Array | null> {
    const writer = stream.writable.getWriter();
    void writer.write(data as unknown as BufferSource).then(() => writer.close()).catch(() => {});
    const reader = stream.readable.getReader();
    const parts: Uint8Array[] = [];
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > limit) {
                void reader.cancel();
                return null;
            }
            parts.push(value);
        }
    } catch {
        return null;
    }
    const out = new Uint8Array(length);
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

/** Write an offer or an answer as text to paste: compressed, then base64 safe in a URL or a chat. */
export async function encodeCode(kind: CodeKind, description: RTCSessionDescriptionInit): Promise<string> {
    const json = new TextEncoder().encode(JSON.stringify({ type: description.type, sdp: description.sdp }));
    const packed = await pipe(json, new CompressionStream('deflate-raw'), SDP_LIMIT);
    const code = packed ? PREFIX[kind] + base64url(packed) : null;
    // What the other side would refuse to read is not handed out.
    if (!code || code.length > CODE_LIMIT) throw new Error(`This ${kind === 'invite' ? 'invitation' : 'answer'} came out too long to paste: this computer offers too many network addresses. Try again on fewer networks (turn off a VPN, say).`);
    return code;
}

/**
 * Read a pasted invitation or answer. Spaces and line breaks a chat put in
 * are ignored. Throws, in words a person can act on, when it is not one.
 */
export async function decodeCode(kind: CodeKind, text: string): Promise<RTCSessionDescriptionInit> {
    const code = text.replace(/\s+/g, '');
    const other = kind === 'invite' ? 'answer' : 'invite';
    if (code.startsWith(PREFIX[other])) {
        throw new Error(kind === 'invite' ? 'This is an answer, not an invitation: paste it on the side that made the invitation.' : 'This is an invitation, not an answer: paste it under Join.');
    }
    if (!code.startsWith(PREFIX[kind])) throw new Error(`This is not an Openjammer ${kind === 'invite' ? 'invitation' : 'answer'}: it should start with ${PREFIX[kind]}`);
    if (code.length > CODE_LIMIT) throw new Error('This text is too long to be an invitation or an answer.');
    const packed = unbase64url(code.slice(PREFIX[kind].length));
    const json = packed ? await pipe(packed, new DecompressionStream('deflate-raw'), SDP_LIMIT) : null;
    if (!json) throw new Error('This text is cut short or changed: copy it again, whole.');
    let read: unknown;
    try {
        read = JSON.parse(new TextDecoder().decode(json));
    } catch {
        throw new Error('This text is cut short or changed: copy it again, whole.');
    }
    const type = kind === 'invite' ? 'offer' : 'answer';
    const found = read as { type?: unknown; sdp?: unknown };
    if (typeof found !== 'object' || found === null || found.type !== type || typeof found.sdp !== 'string' || !found.sdp.startsWith('v=0')) {
        throw new Error('This text is cut short or changed: copy it again, whole.');
    }
    return { type, sdp: found.sdp };
}

/** How much may wait in the channel's buffer before the link waits for it to drain. */
const BUFFER_HIGH = 4 * 1024 * 1024;
const BUFFER_LOW = 1024 * 1024;

/** A data channel as a {@link PeerChannel}. Exported for tests. */
export function channelOf(channel: RTCDataChannel, pc: Pick<RTCPeerConnection, 'close' | 'addEventListener' | 'connectionState'>): PeerChannel {
    channel.bufferedAmountLowThreshold = BUFFER_LOW;
    let closed = false;
    /** Sends waiting for room, let go when the channel ends (an abrupt close may never say `close`). */
    const waiting = new Set<() => void>();
    const letGo = () => {
        for (const done of [...waiting]) done();
    };
    const wrapped: PeerChannel = {
        onmessage: null,
        onclose: null,
        send(text) {
            if (channel.readyState === 'open') channel.send(text);
        },
        close() {
            closed = true;
            letGo();
            channel.close();
            pc.close();
        },
        drain() {
            if (closed || channel.readyState !== 'open' || channel.bufferedAmount <= BUFFER_HIGH) return Promise.resolve();
            return new Promise((resolve) => {
                const done = () => {
                    waiting.delete(done);
                    channel.removeEventListener('bufferedamountlow', done);
                    channel.removeEventListener('close', done);
                    resolve();
                };
                waiting.add(done);
                channel.addEventListener('bufferedamountlow', done);
                channel.addEventListener('close', done);
            });
        },
    };
    channel.onmessage = (event: MessageEvent) => wrapped.onmessage?.(event.data);
    const gone = () => {
        letGo();
        if (closed) return;
        closed = true;
        wrapped.onclose?.();
    };
    channel.onclose = gone;
    pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') gone();
    });
    return wrapped;
}

export interface RtcLinkOptions {
    /** The STUN servers to ask (default: {@link STUN_SERVER}); none for a link on one network. */
    iceServers?: RTCIceServer[];
    /** How long to gather candidates before making the text with what was found. */
    gatherMs?: number;
    /** The peer connection to use (a test hands in a fake). */
    Peer?: typeof RTCPeerConnection;
}

/**
 * One attempt at a link: make an invitation and take the answer, or take an
 * invitation and make the answer. `open` settles once the channel is open.
 */
export class RtcLink {
    private readonly pc: RTCPeerConnection;
    private readonly gatherMs: number;
    private readonly abort = new AbortController();
    private resolveOpen!: (channel: PeerChannel) => void;
    private rejectOpen!: (error: Error) => void;
    /** The channel, once open. */
    readonly open: Promise<PeerChannel>;

    constructor(options: RtcLinkOptions = {}) {
        const Peer = options.Peer ?? RTCPeerConnection;
        this.pc = new Peer({ iceServers: options.iceServers ?? DEFAULT_ICE });
        this.gatherMs = options.gatherMs ?? 5000;
        this.open = new Promise((resolve, reject) => {
            this.resolveOpen = resolve;
            this.rejectOpen = reject;
        });
        // Nobody waits on it until the channel is wanted.
        this.open.catch(() => {});
        this.pc.addEventListener('connectionstatechange', () => {
            if (this.pc.connectionState === 'failed') this.rejectOpen(new Error('The two computers could not reach each other directly. Nothing is relayed, so the link was not made.'));
        });
    }

    private wire(channel: RTCDataChannel): void {
        // A channel that fails or closes before it opens ends the attempt; once open, `channelOf` handles its end.
        const failed = () => this.rejectOpen(new Error('The link closed before it opened. Make a fresh invitation and try again.'));
        channel.addEventListener('error', failed);
        channel.addEventListener('close', failed);
        channel.onopen = () => {
            channel.removeEventListener('error', failed);
            channel.removeEventListener('close', failed);
            this.resolveOpen(channelOf(channel, this.pc));
        };
    }

    private async described(): Promise<RTCSessionDescriptionInit> {
        await waitForIce(this.pc, this.gatherMs, this.abort.signal);
        const description = this.pc.localDescription;
        if (!description || !/^a=candidate:/m.test(description.sdp)) {
            throw new Error('No way to reach this computer was found. Check the network connection.');
        }
        return description;
    }

    /** Make an invitation to send to the other person. */
    async invite(): Promise<string> {
        this.wire(this.pc.createDataChannel('openjammer-link', { ordered: true }));
        await this.pc.setLocalDescription(await this.pc.createOffer());
        return encodeCode('invite', await this.described());
    }

    /** Take the answer the other person sent back. */
    async accept(answer: string): Promise<void> {
        await this.pc.setRemoteDescription(await decodeCode('answer', answer));
    }

    /** Take an invitation, and make the answer to send back. */
    async join(invitation: string): Promise<string> {
        const offer = await decodeCode('invite', invitation);
        this.pc.ondatachannel = (event) => this.wire(event.channel);
        await this.pc.setRemoteDescription(offer);
        await this.pc.setLocalDescription(await this.pc.createAnswer());
        return encodeCode('answer', await this.described());
    }

    /** Give up this attempt. */
    close(): void {
        this.abort.abort();
        this.rejectOpen(new Error('closed'));
        this.pc.close();
    }
}

/** Two channels joined to each other in memory, as two linked pages would be (for tests). */
export function channelPair(): [PeerChannel, PeerChannel] {
    const make = (): PeerChannel & { other?: PeerChannel; closed: boolean } => ({
        onmessage: null,
        onclose: null,
        closed: false,
        send(text) {
            const other = this.other as (PeerChannel & { closed: boolean }) | undefined;
            if (this.closed || !other || other.closed) return;
            setTimeout(() => {
                if (!other.closed) other.onmessage?.(text);
            }, 0);
        },
        close() {
            if (this.closed) return;
            this.closed = true;
            const other = this.other as (PeerChannel & { closed: boolean }) | undefined;
            setTimeout(() => {
                if (other && !other.closed) {
                    other.closed = true;
                    other.onclose?.();
                }
            }, 0);
        },
        drain: () => Promise.resolve(),
    });
    const a = make();
    const b = make();
    a.other = b;
    b.other = a;
    return [a, b];
}
