/**
 * The engine in a page, on the audio thread (plan step A13): `oj-web` and the
 * kinds' modules run here, block by block, and every client of the page
 * talks to them over a `MessagePort` in the lines of `oj serve`'s door
 * (`webDoor.ts`).
 *
 * This scope has no `fetch`, no `importScripts` and no sockets: the engine
 * can reach nothing outside the page. The bytes it runs come from the main
 * thread (`webCore.ts`), which fetched them from the page's own origin and
 * checked each against its hash. They come as bytes, not compiled modules:
 * Chromium drops a message holding a `WebAssembly.Module` on its way into a
 * worklet when the page is cross-origin isolated, without a word.
 *
 * Messages on the node's port, from the main thread:
 *   { type: 'boot', engine, kinds, patch, word, latencyMs }
 *   { type: 'connect', port }    a client's port; its lines go through a door
 *   { type: 'sound', running, latencyMs }
 * and to it:
 *   { type: 'booted', problems } | { type: 'failed', reasons }
 */

import { WebHub, servePort } from './webDoor';
import { BLOCK, WebEngine, reasons, type WebKind } from './webEngine';

/**
 * The AudioWorklet's own globals, read from the scope rather than declared
 * globally, so that this file needs no declarations of another worklet's.
 */
interface WorkletScope {
    AudioWorkletProcessor: new () => { readonly port: MessagePort };
    registerProcessor(name: string, processor: new () => unknown): void;
    sampleRate: number;
}
const scope = globalThis as unknown as WorkletScope;

interface Boot {
    type: 'boot';
    engine: ArrayBuffer;
    kinds: WebKind[];
    patch: string;
    word: string;
    latencyMs: number;
}

type Message = Boot | { type: 'connect'; port: MessagePort } | { type: 'sound'; running: boolean; latencyMs: number };

class OjWebProcessor extends scope.AudioWorkletProcessor {
    private engine: WebEngine | null = null;
    private hub: WebHub | null = null;
    private played = 0;
    private running = false;
    private latencyMs = 0;
    /** Clients that connected before the engine was up: they are let in once it is. */
    private waiting: MessagePort[] = [];

    constructor() {
        super();
        this.port.onmessage = (event: MessageEvent<Message>) => this.message(event.data);
    }

    private message(data: Message): void {
        if (data.type === 'boot') this.boot(data);
        else if (data.type === 'connect') this.connect(data.port);
        else if (data.type === 'sound') {
            const changed = this.running !== data.running;
            this.running = data.running;
            this.latencyMs = data.latencyMs;
            if (changed) this.hub?.soundChanged();
        }
    }

    private boot(boot: Boot): void {
        try {
            const engine = new WebEngine(boot.engine);
            const problems = engine.loadKinds(boot.kinds);
            const loaded = engine.say(`load\n${boot.patch}`);
            if (!loaded.endsWith('ok')) throw new Error(`the patch does not load: ${reasons(loaded).join('; ')}`);
            const started = engine.say(`run ${scope.sampleRate}`);
            if (!started.endsWith('ok')) throw new Error(`the patch does not run: ${reasons(started).join('; ')}`);
            this.engine = engine;
            this.latencyMs = boot.latencyMs;
            this.hub = new WebHub(engine, boot.word, () => ({
                rate: scope.sampleRate,
                running: this.running,
                latencyMs: this.latencyMs,
                played: this.played,
            }));
            this.port.postMessage({ type: 'booted', problems });
            for (const port of this.waiting) this.connect(port);
            this.waiting = [];
        } catch (error) {
            this.port.postMessage({ type: 'failed', reasons: [error instanceof Error ? error.message : String(error)] });
            for (const port of this.waiting) port.close();
            this.waiting = [];
        }
    }

    private connect(port: MessagePort): void {
        const hub = this.hub;
        if (!hub) {
            this.waiting.push(port);
            return;
        }
        servePort(hub, port);
    }

    process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
        const engine = this.engine;
        const out = outputs[0];
        if (!engine || !out?.length) return true;
        const frames = Math.min(out[0]!.length, BLOCK);
        const { samples, channels } = engine.block(frames);
        // Held (`audio mute`): the patch runs on, the page hears silence.
        const silent = !channels || this.hub!.muted;
        for (let c = 0; c < out.length; c++) {
            const channel = out[c]!;
            if (silent) {
                channel.fill(0);
                continue;
            }
            // A mono patch is heard on both sides; more channels than the page has are left out.
            const from = Math.min(c, channels - 1);
            for (let f = 0; f < frames; f++) channel[f] = samples[f * channels + from]!;
        }
        this.played += frames;
        this.hub?.tick(frames, scope.sampleRate);
        return true;
    }
}

scope.registerProcessor('oj-web', OjWebProcessor);
