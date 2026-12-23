/**
 * Speech to words, on this computer: Whisper (base, many languages) in a
 * worker of its own, so neither the canvas nor the sound waits for it. The
 * model is fetched the first time, and kept by the browser after that.
 */

import { env, type PreTrainedModel, Tensor, WhisperForConditionalGeneration, WhisperProcessor, WhisperTokenizer, type ProgressInfo } from '@huggingface/transformers';
import glue from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

const MODEL = 'onnx-community/whisper-base';
const REVISION = '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c';
/** What Whisper hears at once: 30 seconds of 16 kHz. */
const AT_ONCE = 30 * 16_000;

/** Nothing to hear: only get ready. */
export type ToRecogniser = { id: number; sound?: Float32Array };
/** `fetched`: how much of the model is here, 0 to 1. */
export type FromRecogniser = { fetched: number } | { id: number; words: string } | { id: number; failed: string };

env.allowLocalModels = false;
// The runtime is part of this app, not fetched from somebody else's server.
env.useWasmCache = false;
env.backends.onnx.wasm!.wasmPaths = { mjs: new URL(glue, self.location.href).href, wasm: new URL(wasm, self.location.href).href };

const say = (message: FromRecogniser) => self.postMessage(message);

async function load() {
    const files = new Map<string, { loaded: number; total: number }>();
    const progress_callback = (info: ProgressInfo) => {
        // The two parts of the model are nearly all of it; a share is only true once both are on their way.
        if (info.status !== 'progress' || !info.file.endsWith('.onnx')) return;
        files.set(info.file, info);
        if (files.size < 2) return;
        const sum = (part: 'loaded' | 'total') => [...files.values()].reduce((all, file) => all + file[part], 0);
        say({ fetched: sum('loaded') / sum('total') });
    };
    const from = { revision: REVISION, progress_callback };
    const [processor, tokenizer, model] = await Promise.all([
        WhisperProcessor.from_pretrained(MODEL, from),
        WhisperTokenizer.from_pretrained(MODEL, from),
        WhisperForConditionalGeneration.from_pretrained(MODEL, { ...from, device: 'wasm', dtype: 'q8' }),
    ]);
    // What the encoder made is handed on, so that it runs once and not again for the words.
    model.forward_params = [...model.forward_params, 'encoder_outputs'];
    return { processor, tokenizer, model };
}

let loaded: ReturnType<typeof load> | undefined;
const ready = () =>
    (loaded ??= load().catch((error: unknown) => {
        // No connection just now is not none later.
        loaded = undefined;
        throw error;
    }));

/** The library takes everything for English unless told, so the model is asked first which language it hears. */
async function languageOf(model: PreTrainedModel, encoder_outputs: Tensor): Promise<string> {
    const { decoder_start_token_id, lang_to_id } = model.generation_config as unknown as { decoder_start_token_id: number; lang_to_id: Record<string, number> };
    const { logits } = (await model({ encoder_outputs, decoder_input_ids: new Tensor('int64', [BigInt(decoder_start_token_id)], [1, 1]) })) as { logits: Tensor };
    const scores = logits.data as Float32Array;
    const [likeliest] = Object.entries(lang_to_id).reduce((best, one) => (scores[one[1]]! > scores[best[1]]! ? one : best));
    // `<|de|>`
    return likeliest.slice(2, -2);
}

async function recognise(sound: Float32Array): Promise<string> {
    const { processor, tokenizer, model } = await ready();
    const parts: string[] = [];
    let language: string | undefined;
    for (let from = 0; from < sound.length; from += AT_ONCE) {
        const { input_features } = (await processor(sound.subarray(from, from + AT_ONCE))) as { input_features: Tensor };
        const { encoder_outputs } = (await model._prepare_encoder_decoder_kwargs_for_generation({
            inputs_tensor: input_features,
            model_inputs: { input_features },
            model_input_name: 'input_features',
            generation_config: Object.assign(model.generation_config!, { guidance_scale: null }),
        })) as unknown as { encoder_outputs: Tensor };
        language ??= await languageOf(model, encoder_outputs);
        const tokens = (await model.generate({ inputs: input_features, encoder_outputs, language } as never)) as Tensor;
        parts.push(tokenizer.batch_decode(tokens, { skip_special_tokens: true })[0]!.trim());
    }
    return parts.join(' ').trim();
}

self.onmessage = async ({ data: { id, sound } }: MessageEvent<ToRecogniser>) => {
    try {
        if (sound) say({ id, words: await recognise(sound) });
        else await ready();
    } catch (error) {
        say({ id, failed: error instanceof Error ? error.message : String(error) });
    }
};
