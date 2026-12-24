/**
 * Hearing a kept sound by itself, before it is used. The page plays it, so the
 * patch, its history and what plays are not touched.
 *
 * With the engine in the page it goes into the engine's own audio context, and
 * its bytes come straight from the project's files: the audio thread carries
 * neither. On the desktop the engine hands out the bytes (`fetch <hash> kept`)
 * and the page plays them through a context of its own, beside the engine on
 * the computer's usual output; it is there only while a sound is heard.
 *
 * It is as loud as the speaker on the canvas is set, and follows it.
 */

import { create } from 'zustand';
import type { SpeakerNodeData } from '../engine/types';
import { useGraphStore } from '../store/graphStore';
import type { CoreSession } from './CoreSession';
import { fetchBlob, sampleInfoOf, type SampleInfo } from './coreSamples';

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
}

/** The bytes of a kept sound, used by the patch or not. */
export const keptBytes = (session: CoreSession, hash: string) => (page ? page.bytes(hash) : fetchBlob(session, hash, true));

/** The shape of a kept sound, read once; null when it is no sound a page can read. */
export const keptInfo = (session: CoreSession, hash: string): Promise<SampleInfo | null> => sampleInfoOf(session, hash, keptBytes);

/** How many sounds stay ready to be heard again at once. */
const READY = 6;
const decoded = new Map<string, Promise<AudioBuffer | null>>();

/** Have a sound ready, so that the press on it is heard at once. */
export function readySound(session: CoreSession, hash: string): Promise<AudioBuffer | null> {
    const found = decoded.get(hash) ?? keptBytes(session, hash)
        // Decoding takes the bytes away, and these may be the project's own: a copy goes.
        .then((bytes) => bytes && new OfflineAudioContext(1, 1, page?.context.sampleRate ?? 48_000).decodeAudioData(bytes.slice().buffer))
        .catch(() => null)
        .then((buffer) => {
            if (!buffer) decoded.delete(hash);
            return buffer;
        });
    decoded.delete(hash);
    decoded.set(hash, found);
    if (decoded.size > READY) decoded.delete(decoded.keys().next().value!);
    return found;
}

/** The hash of the sound that is heard, or is about to be. */
export const useHearing = create<{ hash: string | null }>(() => ({ hash: null }));

interface Playing {
    context: AudioContext;
    source: AudioBufferSourceNode;
    level: GainNode;
    since: number;
    seconds: number;
    letGo: () => void;
}
let playing: Playing | null = null;
let own: AudioContext | null = null;
let turn = 0;

/** How loud the speaker of the canvas is set. */
export function speakerLevel(): number {
    const speaker = [...useGraphStore.getState().nodes.values()].find((node) => node.type === 'speaker' && !node.parentId);
    const { volume = 1, isMuted = false } = (speaker?.data ?? {}) as Partial<SpeakerNodeData>;
    return isMuted ? 0 : volume;
}

/** How much of the sound has been heard, 0 to 1. */
export function heardOf(): number {
    return playing ? Math.min(1, Math.max(0, (playing.context.currentTime - playing.since) / playing.seconds)) : 0;
}

/** Play a kept sound from its start, in place of the one that is heard. False when it cannot be played. */
export async function hear(session: CoreSession, hash: string): Promise<boolean> {
    stopHearing();
    const mine = turn;
    useHearing.setState({ hash });
    const buffer = await readySound(session, hash);
    if (mine !== turn) return true;
    if (!buffer) {
        stopHearing();
        return false;
    }
    const context = page?.context ?? (own ??= new AudioContext());
    if (context.state !== 'running') await context.resume();
    if (mine !== turn) return true;
    const level = new GainNode(context, { gain: speakerLevel() });
    const source = new AudioBufferSourceNode(context, { buffer });
    source.connect(level).connect(context.destination);
    source.onended = () => {
        if (mine === turn) stopHearing();
    };
    source.start();
    const letGo = useGraphStore.subscribe(() => level.gain.setTargetAtTime(speakerLevel(), context.currentTime, 0.01));
    playing = { context, source, level, since: context.currentTime, seconds: buffer.duration, letGo };
    return true;
}

/** Let go of the sound that is heard, without a click. */
export function stopHearing(): void {
    turn++;
    const was = playing;
    playing = null;
    if (useHearing.getState().hash !== null) useHearing.setState({ hash: null });
    if (!was) return;
    was.letGo();
    const { context, level, source } = was;
    level.gain.cancelScheduledValues(context.currentTime);
    level.gain.setTargetAtTime(0, context.currentTime, 0.005);
    source.onended = () => {
        level.disconnect();
        // The output is let go of too, unless another sound took it.
        if (context === own && !playing && useHearing.getState().hash === null) void own.suspend();
    };
    // One that ended by itself says so no more: it is let go of here.
    if (context.currentTime - was.since >= was.seconds) source.onended(new Event('ended'));
    else source.stop(context.currentTime + 0.04);
}
