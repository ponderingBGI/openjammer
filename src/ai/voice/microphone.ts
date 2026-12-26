/** The person's voice, from the moment they start until they stop: the microphone is open only in between. */

import { isTauri } from '../tauri';

const RATE = 16_000;
/** People let go of the key on the last sound of the last word. */
const TAIL_MS = 180;
/** Shorter than any word. */
const LEAST_S = 0.3;
/** Below this it is the room, not a voice. */
const QUIET = 0.006;

export interface Listening {
    /** How loud it is right now, 0 to 1. */
    level: () => number;
    /** Stop and hand over what was said, mono at 16 kHz; null when nobody said anything. */
    stop: () => Promise<Float32Array<ArrayBuffer> | null>;
    /** Stop and forget it. */
    cancel: () => void;
}

/** The loudest twentieth of a second. */
export function loudest(sound: Float32Array): number {
    const step = RATE / 20;
    let most = 0;
    for (let from = 0; from < sound.length; from += step) {
        const part = sound.subarray(from, from + step);
        most = Math.max(most, Math.sqrt(part.reduce((sum, x) => sum + x * x, 0) / part.length));
    }
    return most;
}

/** What to tell the person when the microphone does not open. */
export function whyNoMicrophone(error: unknown): string {
    const { name } = error as { name?: string };
    if (name === 'NotAllowedError' || name === 'SecurityError') return 'The microphone is not allowed here.';
    return name === 'NotReadableError' ? 'Another program holds the microphone.' : 'No microphone found.';
}

/**
 * Whether the music can be taken out of what the microphone hears. Only
 * Chromium does it by itself, for the sound of its own page. Elsewhere the
 * system does it for a call, and turns down everything else that plays (WebKit
 * bug 177276): the music goes on as it is, and the recogniser hears a voice
 * that is as loud as the music.
 */
const takesOutMusic = () => 'userAgentData' in navigator && !isTauri();

/** Open it. `onPiece` hears it while it is spoken. */
export async function listen(onPiece?: (sound: Float32Array, rate: number) => void): Promise<Listening> {
    const clean = takesOutMusic();
    // Where a page may not have one at all, there is no `mediaDevices`.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: clean, noiseSuppression: clean, autoGainControl: clean } });
    const context = new AudioContext();
    const meter = context.createAnalyser();
    meter.fftSize = 1024;
    const source = context.createMediaStreamSource(stream);
    source.connect(meter);
    if (onPiece) {
        // Old, and in every browser: a worklet is a file of its own for ten lines.
        const pieces = context.createScriptProcessor(2048, 1, 1);
        pieces.onaudioprocess = ({ inputBuffer }) => onPiece(new Float32Array(inputBuffer.getChannelData(0)), context.sampleRate);
        source.connect(pieces);
        pieces.connect(context.destination);
    }
    const window = new Float32Array(meter.fftSize);
    const recorder = new MediaRecorder(stream);
    const parts: Blob[] = [];
    recorder.ondataavailable = ({ data }) => parts.push(data);
    recorder.start();
    const close = () => {
        for (const track of stream.getTracks()) track.stop();
        void context.close();
    };
    return {
        level: () => {
            meter.getFloatTimeDomainData(window);
            // Ears hear loudness much as its root: a quiet voice moves the string too.
            return Math.min(1, 2.4 * (window.reduce((sum, x) => sum + x * x, 0) / window.length) ** 0.25);
        },
        stop: async () => {
            await new Promise((resolve) => setTimeout(resolve, TAIL_MS));
            const ended = new Promise((resolve) => (recorder.onstop = resolve));
            // A microphone that was pulled out has stopped it already.
            if (recorder.state !== 'inactive') {
                recorder.stop();
                await ended;
            }
            close();
            const recorded = await new Blob(parts, { type: recorder.mimeType }).arrayBuffer();
            if (!recorded.byteLength) return null;
            // Decoding in a context of this rate brings it to 16 kHz. An interface may have the microphone in any of its inputs.
            const decoded = await new OfflineAudioContext(1, RATE, RATE).decodeAudioData(recorded);
            const sound = Array.from({ length: decoded.numberOfChannels }, (_, channel) => decoded.getChannelData(channel)).reduce((best, one) => (loudest(one) > loudest(best) ? one : best));
            return sound.length < LEAST_S * RATE || loudest(sound) < QUIET ? null : new Float32Array(sound);
        },
        cancel: () => {
            if (recorder.state !== 'inactive') recorder.stop();
            close();
        },
    };
}
