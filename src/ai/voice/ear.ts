/**
 * Whose ears hear the person. The best are those of the assistant they talk
 * to: Claude Code's own dictation, which listens while they speak, and Codex and
 * Antigravity, whose models hear the sound itself. Where neither is there, their
 * Superwhisper, and else the small recogniser the page brings (`recognise`).
 */

import { writeWav } from '../../core/coreSamples';
import { useAccount, type Account } from '../ask/account';
import { useModels } from '../assistant/models';
import { closeEar, earHears, earStops, openEar, transcribe } from '../assistant/shell';
import { isTauri } from '../tauri';
import { logger } from '../../utils/log';
import { recognise } from './recognise';

const log = logger('voice');

/** What the ears of Claude Code take. */
export const EAR_RATE = 48_000;
/** What a recogniser takes. */
export const RATE = 16_000;

/** `sound` at another rate: between two samples it is a straight line, which is plenty for a voice. */
export function atRate(sound: Float32Array, from: number, to: number): Float32Array<ArrayBuffer> {
    if (from === to) return new Float32Array(sound);
    const step = from / to;
    const wide = Math.max(1, Math.round(step));
    const made = new Float32Array(Math.floor(sound.length / step));
    for (let i = 0; i < made.length; i++) {
        const at = i * step;
        const first = Math.floor(at);
        if (wide === 1) {
            const here = sound[first]!;
            made[i] = here + ((sound[first + 1] ?? here) - here) * (at - first);
            continue;
        }
        // Down to fewer samples: the middle of the ones it stands for, so that nothing high comes back low.
        let sum = 0;
        for (let k = 0; k < wide; k++) sum += sound[Math.min(sound.length - 1, first + k)]!;
        made[i] = sum / wide;
    }
    return made;
}

/** As 16-bit samples. */
export function small(sound: Float32Array): Uint8Array {
    const samples = new Int16Array(sound.length);
    for (let i = 0; i < sound.length; i++) samples[i] = Math.round(Math.max(-1, Math.min(1, sound[i]!)) * 32_767);
    return new Uint8Array(samples.buffer);
}

export const base64 = (bytes: Uint8Array): string => {
    let text = '';
    for (let from = 0; from < bytes.length; from += 0x8000) text += String.fromCharCode(...bytes.subarray(from, from + 0x8000));
    return btoa(text);
};

/** The samples of a piece for {@link CoreSession.pour}. */
export const samplesOf = (piece: string): Float32Array => new Float32Array(Uint8Array.from(atob(piece), (letter) => letter.charCodeAt(0)).buffer);

/** Whether the model of this account hears for itself. */
export function hears({ service, model }: Account): boolean {
    if (service === 'antigravity') return model.startsWith('gemini');
    if (service !== 'codex') return false;
    const said = useModels.getState().of.codex?.find(({ id }) => id === model)?.hears;
    // An Astra from before 6.3 reads and sees, and does not hear.
    const [, major = 0, minor = 0] = /^gpt-(\d+)(?:\.(\d+))?-astra/.exec(model) ?? [];
    return said ?? Number(major) * 100 + Number(minor) >= 603;
}

/** What was said, as a model with ears takes it. */
export const asSound = (sound: Float32Array): string => `data:audio/wav;base64,${base64(writeWav([sound], RATE))}`;

/** Music, as a model with ears takes it: in 16 bits, for there is more of it than of speech. */
export function asMusic(sound: Float32Array, rate: number): string {
    const head = new DataView(new ArrayBuffer(44));
    const samples = small(sound);
    [...'RIFF    WAVEfmt '].forEach((letter, at) => head.setUint8(at, letter.charCodeAt(0)));
    head.setUint32(4, 36 + samples.length, true);
    head.setUint32(16, 16, true);
    [1, 1].forEach((value, at) => head.setUint16(20 + 2 * at, value, true));
    head.setUint32(24, rate, true);
    head.setUint32(28, rate * 2, true);
    head.setUint16(32, 2, true);
    head.setUint16(34, 16, true);
    [...'data'].forEach((letter, at) => head.setUint8(36 + at, letter.charCodeAt(0)));
    head.setUint32(40, samples.length, true);
    const bytes = new Uint8Array(44 + samples.length);
    bytes.set(new Uint8Array(head.buffer));
    bytes.set(samples, 44);
    return `data:audio/wav;base64,${base64(bytes)}`;
}

/** The language of the person's system by its English name, as Claude Code is told it. */
export function language(tag = navigator.language): string {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(tag.split('-')[0] || 'en')!.toLowerCase();
}

/** `asks`: it wants to know whether its folder is trusted, which is asked once they talk and not before. */
let ear: 'none' | 'opening' | 'ready' | 'asks' = 'none';

/** Have the ears of Claude Code ready, where it does the asking. It takes some seconds, so it is done before anybody talks. */
export async function readyEar(talks = false): Promise<void> {
    if (!isTauri() || ear !== 'none' || useAccount.getState().account?.service !== 'claudecode') return;
    ear = 'opening';
    try {
        await openEar(language(), talks);
        ear = 'ready';
    } catch (error) {
        // Others listen instead. It is tried again when the account is chosen again, or the app starts.
        if (!talks && String(error).includes('let into its folder')) ear = 'asks';
        else log.info(`Claude Code does not listen: ${String(error)}`);
    }
}

useAccount.subscribe(({ account }, before) => {
    if (account?.service === before.account?.service || ear === 'none') return;
    ear = 'none';
    void closeEar().catch(() => {});
});

export interface LiveEar {
    hear: (sound: Float32Array, rate: number) => void;
    /** The words, or null when it heard none: others are asked then. */
    stop: () => Promise<string | null>;
}

/** The ears that listen while somebody talks; null when there are none now. */
export function liveEar(): LiveEar | null {
    if (ear === 'asks') {
        ear = 'none';
        void readyEar(true);
    }
    if (ear !== 'ready') return null;
    // One piece after another, whatever the way there takes.
    let last: Promise<unknown> = Promise.resolve();
    let deaf = false;
    return {
        hear: (sound, rate) => {
            last = last.then(() => earHears(small(atRate(sound, rate, EAR_RATE)))).catch(() => (deaf = true));
        },
        stop: async () => {
            await last;
            try {
                return (await earStops()) || null;
            } catch (error) {
                log.info(`Claude Code heard nothing: ${String(error)}`);
                // It may be gone, or asked something nobody saw: a new one is ready for the next time.
                ear = 'none';
                void readyEar();
                return null;
            } finally {
                if (deaf) ear = 'none';
            }
        },
    };
}

let superwhisper = true;

/** The words in what was said, mono at 16 kHz, when nobody heard them live. */
export async function wordsIn(sound: Float32Array<ArrayBuffer>, onFetched?: (share: number) => void): Promise<string> {
    if (isTauri() && superwhisper) {
        try {
            return await transcribe(writeWav([sound], RATE));
        } catch (error) {
            // Not here, or not running: not asked again until the app starts anew.
            superwhisper = false;
            log.info(`Superwhisper does not listen: ${String(error)}`);
        }
    }
    return recognise(sound, onFetched);
}
