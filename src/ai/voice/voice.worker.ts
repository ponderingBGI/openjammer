/**
 * Words to speech, on this computer: Supertonic 2 in a worker of its own, for
 * the assistants that have no voice. The model is fetched the first time, and
 * kept by the browser after that.
 */

import { env, pipeline, type TextToAudioPipeline } from '@huggingface/transformers';
import glue from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

const MODEL = 'onnx-community/Supertonic-TTS-2-ONNX';
const REVISION = '68d4d9420d0e0e51d14656e1ec5c9b091490b49e';
const VOICE = `https://huggingface.co/${MODEL}/resolve/${REVISION}/voices/F1.bin`;
const LANGUAGES = ['en', 'ko', 'es', 'pt', 'fr'];
/** More of them sound a little better, and take longer. */
const STEPS = 5;
const SPEED = 1.1;

/** Without words: only get ready. */
export type ToVoice = { id: number; words?: string; language?: string };
export type FromVoice = { id: number; sound: Float32Array<ArrayBuffer>; rate: number } | { id: number; ready: true } | { id: number; failed: string };

env.allowLocalModels = false;
// The runtime is part of this app, not fetched from somebody else's server.
env.useWasmCache = false;
env.backends.onnx.wasm!.wasmPaths = { mjs: new URL(glue, self.location.href).href, wasm: new URL(wasm, self.location.href).href };

const say = (message: FromVoice, moved: Transferable[] = []) => self.postMessage(message, { transfer: moved });

/** The one file the library does not keep by itself. */
async function kept(url: string): Promise<Float32Array> {
    const cache = await caches.open('assistant-voice');
    let found = await cache.match(url);
    if (!found) {
        const fresh = await fetch(url);
        if (!fresh.ok) throw new Error(`The voice could not be fetched: ${fresh.status}`);
        await cache.put(url, fresh.clone());
        found = fresh;
    }
    return new Float32Array(await found.arrayBuffer());
}

async function load() {
    const [speak, voice] = await Promise.all([pipeline('text-to-speech', MODEL, { revision: REVISION, device: 'wasm', dtype: 'fp32' }) as Promise<TextToAudioPipeline>, kept(VOICE)]);
    return { speak, voice };
}

let loaded: ReturnType<typeof load> | undefined;
const ready = () =>
    (loaded ??= load().catch((error: unknown) => {
        // No connection just now is not none later.
        loaded = undefined;
        throw error;
    }));

self.onmessage = async ({ data: { id, words, language = 'en' } }: MessageEvent<ToVoice>) => {
    try {
        const { speak, voice } = await ready();
        if (!words) return say({ id, ready: true });
        const tongue = LANGUAGES.includes(language) ? language : 'en';
        const { audio, sampling_rate } = await speak(`<${tongue}>${words}</${tongue}>`, { speaker_embeddings: voice, num_inference_steps: STEPS, speed: SPEED });
        const sound = new Float32Array(audio as Float32Array);
        say({ id, sound, rate: sampling_rate }, [sound.buffer]);
    } catch (error) {
        say({ id, failed: error instanceof Error ? error.message : String(error) });
    }
};
