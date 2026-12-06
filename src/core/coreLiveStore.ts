/**
 * The live state of a served patch that the interface shows: the sound card
 * (`audio`), the blobs the patch lacks (`missing`) and the keys others hold
 * down on each `keys.in`/`midi.in` node (`played`).
 *
 * `attachCoreLive` keeps it current from one session; the transport pill,
 * the status chip and the faces read it. It holds nothing of clips or of an
 * arrangement: notes come and go, nothing is recorded.
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { parseAudioLine, parseMissingLine, parseNote, type CoreAudio, type MissingBlob } from './coreLive';

export interface CoreLiveState {
    /** The device, or `null` when the patch is served without one (`audio off`) or not yet asked. */
    audio: CoreAudio | null;
    /** True once `audio` was answered on this connection. */
    audioKnown: boolean;
    /** Blobs the patch names whose bytes are not here, by hash. */
    missing: ReadonlyMap<string, MissingBlob>;
    /** Keys others hold down, by node: what `played` lines say. */
    heldByOthers: Readonly<Record<string, readonly number[]>>;
    /** Hashes whose bytes this page is sending, with the bytes sent so far. */
    sending: Readonly<Record<string, { sent: number; size: number }>>;
}

const EMPTY: CoreLiveState = { audio: null, audioKnown: false, missing: new Map(), heldByOthers: {}, sending: {} };

export const useCoreLive = create<CoreLiveState>(() => EMPTY);

/** How often the sound card's counts are read while the page shows them. */
export const AUDIO_POLL_MS = 2000;

/**
 * Follow one session. Returns the function that stops following and clears
 * what was shown.
 */
export function attachCoreLive(session: CoreSession): () => void {
    let alive = true;
    const readAudio = async () => {
        if (session.status !== 'live') return;
        const answer = await session.request('audio');
        if (!alive || answer.gone) return;
        const line = answer.lines.find((l) => l.head === 'audio');
        useCoreLive.setState({ audio: line ? parseAudioLine(line.rest) : null, audioKnown: true });
    };
    const readMissing = async () => {
        if (session.status !== 'live') return;
        const missing = await session.missingBlobs();
        if (!alive) return;
        useCoreLive.setState({ missing: new Map(missing.map((m) => [m.hash, m])) });
    };
    const poll = setInterval(() => void readAudio(), AUDIO_POLL_MS);

    const offs = [
        session.on('status', (status) => {
            if (status === 'live') {
                void readAudio();
                void readMissing();
            } else if (status !== 'connecting') {
                // Keys others held are let go by the engine when they leave;
                // a lost connection hears none of it, so start clean.
                useCoreLive.setState({ heldByOthers: {} });
            }
        }),
        session.on('loaded', () => void readMissing()),
        session.on('op', () => {
            // An input set to a new blob, or a node that named one removed.
            if (useCoreLive.getState().missing.size > 0) void readMissing();
        }),
        session.on('muted', (muted) => {
            const audio = useCoreLive.getState().audio;
            if (audio) useCoreLive.setState({ audio: { ...audio, muted } });
            void readAudio();
        }),
        session.on('underrun', () => void readAudio()),
        session.on('missing', (rest) => {
            const missing = parseMissingLine(rest);
            if (!missing) return;
            const next = new Map(useCoreLive.getState().missing);
            next.set(missing.hash, missing);
            useCoreLive.setState({ missing: next });
        }),
        session.on('played', (node, words) => {
            const note = parseNote(words.split(/\s+/));
            if (!note) return;
            const held = useCoreLive.getState().heldByOthers;
            const keys = held[node] ?? [];
            let next: readonly number[] = keys;
            if (note.what === 'on' && note.key !== undefined && !keys.includes(note.key)) next = [...keys, note.key];
            else if (note.what === 'off') next = keys.filter((k) => k !== note.key);
            else if (note.what === 'all') next = [];
            if (next !== keys) useCoreLive.setState({ heldByOthers: { ...held, [node]: next } });
        }),
    ];
    if (session.status === 'live') {
        void readAudio();
        void readMissing();
    }
    return () => {
        alive = false;
        clearInterval(poll);
        for (const off of offs) off();
        useCoreLive.setState(EMPTY);
    };
}

/** Read the blobs the patch lacks again, after this page sent some bytes. */
export async function refreshMissing(session: CoreSession): Promise<void> {
    const missing = await session.missingBlobs();
    useCoreLive.setState({ missing: new Map(missing.map((m) => [m.hash, m])) });
}

/**
 * Start or hold the engine's sound: the transport pill's button and Space on
 * the canvas. Shown at once; the engine's `audio muted|unmuted` confirms it.
 * Does nothing when the engine plays on no device.
 */
export function toggleCoreSound(session: CoreSession | null): void {
    const audio = useCoreLive.getState().audio;
    if (!session || !audio) return;
    const muted = !audio.muted;
    useCoreLive.setState({ audio: { ...audio, muted } });
    void session.mute(muted).then(({ audio: said, answer }) => {
        if (said) useCoreLive.setState({ audio: said });
        else if (!answer.ok) useCoreLive.setState({ audio });
    });
}
