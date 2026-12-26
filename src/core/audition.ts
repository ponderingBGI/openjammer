/**
 * Hearing a kept sound by itself, before it is used. The page plays it, so the
 * patch, its history and what plays are not touched.
 *
 * With the engine in the page it goes into the engine's own audio context, and
 * its bytes come straight from the project's files: the audio thread carries
 * neither. On the desktop the engine hands out the bytes (`fetch <hash> kept`),
 * the page reads them, and the engine plays them over its own output
 * (`engineVoice.ts`), so it is heard where the music is.
 *
 * A file of the person's own folders is heard the same way, without a copy of
 * it in the project: a short one read whole, a song as it plays.
 *
 * It is as loud as the speaker on the canvas is set, and follows it.
 */

import { create } from 'zustand';
import type { SpeakerNodeData } from '../engine/types';
import { graphToday } from '../steps/look';
import { useGraphStore } from '../store/graphStore';
import { parseBlobRef } from './coreLive';
import type { CoreTake } from './coreLiveStore';
import type { CoreSession } from './CoreSession';
import { useCoreRuntime } from './coreRuntime';
import { engineVoice } from './engineVoice';
import { readSound } from './readSound';
import type { FileRead } from './web/soundFiles';
import { fetchBlob, sampleInfoOf, setOwnBlobs, type SampleInfo } from './coreSamples';

/** What the engine in the page lends: where it plays, and the project's files. */
interface PageSound {
    context: AudioContext;
    bytes: (hash: string) => Promise<Uint8Array | null>;
}

let page: PageSound | null = null;

export function setPageSound(next: PageSound | null): void {
    stopHearing();
    decoded.clear();
    page = next;
    setOwnBlobs(next && next.bytes);
}

/** The bytes of a kept sound, used by the patch or not. */
export const keptBytes = (session: CoreSession, hash: string) => fetchBlob(session, hash, true);

/** The shape of a kept sound, read once; null when it is no sound a page can read. */
export const keptInfo = (session: CoreSession, hash: string): Promise<SampleInfo | null> => sampleInfoOf(session, hash, keptBytes);

/** How many sounds stay ready to be heard again at once. */
const READY = 6;
const decoded = new Map<string, Promise<FileRead | null>>();

/** A sound file as the page plays it. */
const readWhole = (bytes: Uint8Array): Promise<FileRead> => readSound(bytes, page?.context.sampleRate);

/** The same for a context of the browser's. */
function bufferOf({ rate, channels }: FileRead): AudioBuffer {
    const buffer = new AudioBuffer({ length: channels[0]!.length, numberOfChannels: channels.length, sampleRate: rate });
    channels.forEach((channel, n) => buffer.copyToChannel(channel, n));
    return buffer;
}

/** Have a sound ready, by the bytes of its file, so that the press on it is heard at once. */
function readyBytes(id: string, read: () => Promise<Uint8Array | null>): Promise<FileRead | null> {
    const found = decoded.get(id) ?? read()
        .then((bytes) => bytes && readWhole(bytes))
        .catch(() => null)
        .then((buffer) => {
            if (!buffer) decoded.delete(id);
            return buffer;
        });
    decoded.delete(id);
    decoded.set(id, found);
    if (decoded.size > READY) decoded.delete(decoded.keys().next().value!);
    return found;
}
/** Have a kept sound ready. */
export const readySound = (session: CoreSession, hash: string) => readyBytes(hash, () => keptBytes(session, hash));

/** Have a file ready, when it can be read without asking. */
export const readyFile = (id: string, read: () => Promise<File>) => readyBytes(id, async () => new Uint8Array(await (await read()).arrayBuffer()));

/** What is heard, or is about to be: the hash of a kept sound, or what a file is known by. */
export const useHearing = create<{ id: string | null }>(() => ({ id: null }));

/** A sound as it can be played: from a place in it (0 to 1), and let go of. */
interface Voice {
    /** How much of it has been heard, 0 to 1. */
    heard: () => number;
    from: (part: number) => Promise<void> | void;
    end: () => void;
}
/** Where a sound is played, and who hears that it ended: in the page's context, or by the engine beside it. */
interface Hearing {
    into: { context: AudioContext; node: AudioNode } | CoreSession;
    ended: () => void;
}
let playing: { voice: Voice; letGo: () => void } | null = null;
let turn = 0;

/** How loud the speaker of the canvas is set. */
export function speakerLevel(): number {
    const speaker = [...graphToday().nodes.values()].find((node) => node.type === 'speaker' && !node.parentId);
    const { volume = 1, isMuted = false } = (speaker?.data ?? {}) as Partial<SpeakerNodeData>;
    return isMuted ? 0 : volume;
}

/** How much of the sound has been heard, 0 to 1. */
export function heardOf(): number {
    return playing ? Math.min(1, Math.max(0, playing.voice.heard())) : 0;
}

/** A sound that is read whole: it is heard without a wait. */
async function wholeVoice({ into, ended }: Hearing, sound: FileRead): Promise<Voice | null> {
    if (!('context' in into)) return engineVoice(into, sound, speakerLevel, ended);
    const { context, node } = into;
    const buffer = bufferOf(sound);
    let source: AudioBufferSourceNode | null = null;
    let since = 0;
    const end = () => {
        if (source) source.onended = null;
        source?.stop();
        source = null;
    };
    return {
        heard: () => (context.currentTime - since) / buffer.duration,
        from(part) {
            end();
            source = new AudioBufferSourceNode(context, { buffer });
            source.connect(node);
            source.onended = ended;
            source.start(0, part * buffer.duration);
            since = context.currentTime - part * buffer.duration;
        },
        end,
    };
}

/** A song, read as it plays: a file, or one on the web by its address. One that the system plays none of is read whole first. Null when it cannot be had. */
async function streamVoice(hearing: Hearing, song: Blob | string): Promise<Voice | null> {
    const { into, ended } = hearing;
    const whole = async (from: Blob | Response) => wholeVoice(hearing, await readWhole(new Uint8Array(await from.arrayBuffer())));
    if (!('context' in into)) {
        const from = typeof song === 'string' ? await fetch(song).catch(() => null) : song;
        return from && (!('ok' in from) || from.ok) ? whole(from).catch(() => null) : null;
    }
    const { context, node } = into;
    const url = typeof song === 'string' ? song : URL.createObjectURL(song);
    const element = new Audio();
    // Without it what comes from another site is silent here.
    element.crossOrigin = 'anonymous';
    element.src = url;
    element.onended = ended;
    const known = await new Promise<boolean>((said) => {
        element.onloadedmetadata = () => said(true);
        element.onerror = () => said(false);
    });
    if (!known) {
        const voice = await fetch(url).then((file) => (file.ok ? whole(file) : null)).catch(() => null);
        if (typeof song !== 'string') URL.revokeObjectURL(url);
        return voice;
    }
    new MediaElementAudioSourceNode(context, { mediaElement: element }).connect(node);
    return {
        heard: () => element.currentTime / (element.duration || 1),
        async from(part) {
            element.currentTime = Number.isFinite(element.duration) ? part * element.duration : 0;
            await element.play();
        },
        end() {
            element.onended = element.onerror = null;
            element.pause();
            element.removeAttribute('src');
            if (typeof song !== 'string') URL.revokeObjectURL(url);
        },
    };
}

/** Have it heard in the page, as loud as the speaker is set. What this gives lets go of it without a click. */
function intoPage(context: AudioContext, level: GainNode, voice: Voice): () => void {
    level.connect(context.destination);
    const off = useGraphStore.subscribe(() => level.gain.setTargetAtTime(speakerLevel(), context.currentTime, 0.01));
    return () => {
        off();
        level.gain.cancelScheduledValues(context.currentTime);
        level.gain.setTargetAtTime(0, context.currentTime, 0.005);
        setTimeout(() => {
            voice.end();
            level.disconnect();
        }, 40);
    };
}

/** Play what `make` answers from a place in it, in place of what is heard. False when it cannot be played; rejects when `make` does. */
async function begin(id: string, part: number, make: (hearing: Hearing) => Promise<Voice | null>): Promise<boolean> {
    stopHearing();
    const mine = turn;
    useHearing.setState({ id });
    const session = useCoreRuntime.getState().binding?.session;
    const context = page?.context;
    const level = context && new GainNode(context, { gain: speakerLevel() });
    if (!level && !session) {
        stopHearing();
        return false;
    }
    const ended = () => {
        if (mine === turn) stopHearing();
    };
    try {
        const voice = await make({ into: level ? { context: page!.context, node: level } : session!, ended });
        if (mine !== turn) {
            voice?.end();
            return true;
        }
        if (!voice) {
            stopHearing();
            return false;
        }
        playing = { voice, letGo: level ? intoPage(context!, level, voice) : () => voice.end() };
    } catch (error) {
        if (mine !== turn) return true;
        stopHearing();
        throw error;
    }
    try {
        if (context && context.state !== 'running') await context.resume();
        if (mine === turn) await playing.voice.from(part);
        return true;
    } catch {
        // Another took its place, which is why it did not begin.
        if (mine !== turn) return true;
        stopHearing();
        return false;
    }
}

/** Play a kept sound, in place of the one that is heard: a short one whole, a song as it is read. False when it cannot be played. */
export const hear = (session: CoreSession, hash: string, part = 0, short = true): Promise<boolean> =>
    begin(hash, part, async (hearing) => {
        if (!short) {
            const bytes = await keptBytes(session, hash);
            return bytes && streamVoice(hearing, new Blob([bytes.slice()]));
        }
        const buffer = await readySound(session, hash);
        return buffer && wholeVoice(hearing, buffer);
    });

/** Up to here a file is read whole before it is heard: in seconds, or bytes when they are not known. */
const WHOLE = { seconds: 15, size: 2 * 1024 ** 2 };
export const isShort = ({ seconds, size }: { seconds?: number; size: number }): boolean => (seconds ? seconds <= WHOLE.seconds : size <= WHOLE.size);

/** Play what a recorder took, from its beginning. */
export const hearTake = (session: CoreSession, { constant, seconds }: CoreTake): Promise<boolean> => hear(session, parseBlobRef(constant)!.hash, 0, isShort({ seconds, size: 0 }));

/** Play a file: a short one as a kept sound, a song as it is read. False when it is no sound; rejects when `read` does. */
export const hearFile = (id: string, short: boolean, read: () => Promise<File>, part = 0): Promise<boolean> =>
    begin(id, part, async (hearing) => {
        if (short && decoded.has(id)) {
            const ready = await decoded.get(id);
            if (ready) return wholeVoice(hearing, ready);
        }
        const file = await read();
        if (!short) return streamVoice(hearing, file);
        const buffer = await readyFile(id, async () => file);
        return buffer && wholeVoice(hearing, buffer);
    });

/** Play a song on the web, read as it plays. False when it cannot be had. */
export const hearAddress = (id: string, address: string, part = 0): Promise<boolean> => begin(id, part, async (hearing) => streamVoice(hearing, address));

/** Go on from another place in the sound that is heard. */
export function hearFrom(part: number): void {
    void playing?.voice.from(part);
}

/** Let go of the sound that is heard, where there is one. Whether there was. */
export function hush(): boolean {
    const heard = useHearing.getState().id !== null;
    if (heard) stopHearing();
    return heard;
}

/** Let go of the sound that is heard, without a click. */
export function stopHearing(): void {
    turn++;
    const was = playing;
    playing = null;
    if (useHearing.getState().id !== null) useHearing.setState({ id: null });
    was?.letGo();
}
