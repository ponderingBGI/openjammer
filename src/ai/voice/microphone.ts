/** The microphone the page opens: only while somebody talks with the assistant. */

import { isTauri } from '../tauri';

const RATE = 16_000;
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
 * bug 177276): the music goes on as it is, and the assistant hears a voice
 * that is as loud as the music.
 */
export const takesOutMusic = () => 'userAgentData' in navigator && !isTauri();

/** Open it, until what this gives is called. `onPiece` hears it; `onGone` is told when it was pulled out. */
export async function openMicrophone(onPiece: (sound: Float32Array, rate: number) => void, onGone: () => void): Promise<() => void> {
    const clean = takesOutMusic();
    // Where a page may not have one at all, there is no `mediaDevices`.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: clean, noiseSuppression: clean, autoGainControl: clean } });
    const context = new AudioContext();
    // Begun by a pad, no hand has touched the page.
    void context.resume();
    // Old, and in every browser: a worklet is a file of its own for ten lines.
    const pieces = context.createScriptProcessor(2048, 2, 1);
    /** How loud each input has been: an interface may have the microphone in either. */
    const loud = [0, 0];
    pieces.onaudioprocess = ({ inputBuffer }) => {
        const sides = Array.from({ length: inputBuffer.numberOfChannels }, (_, channel) => inputBuffer.getChannelData(channel));
        sides.forEach((side, channel) => (loud[channel] = 0.95 * loud[channel]! + side.reduce((sum, x) => sum + x * x, 0)));
        onPiece(new Float32Array(sides[1] && loud[1]! > loud[0]! ? sides[1] : sides[0]!), context.sampleRate);
    };
    context.createMediaStreamSource(stream).connect(pieces);
    pieces.connect(context.destination);
    const tracks = stream.getTracks();
    for (const track of tracks) track.addEventListener('ended', onGone);
    return () => {
        pieces.onaudioprocess = null;
        for (const track of tracks) {
            track.removeEventListener('ended', onGone);
            track.stop();
        }
        void context.close();
    };
}
