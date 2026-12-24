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
 *   { type: 'boot', engine, addons, chosen, shipped, kinds, start, peer, readOnly, word, latencyMs }
 *   { type: 'addons', chosen }    another tab changed which add-ons are on
 *   { type: 'connect', port }    a client's port; its lines go through a door
 *   { type: 'sound', running, latencyMs }
 *   { type: 'snapshot', ask, render? }    the patch, layout, song and own kinds now, for a version, or for a render (kept by no version)
 *   { type: 'restore', ask, patch, layout, song, own }    go back to a version, as an edit
 *   { type: 'give', hash, bytes }    a blob's bytes the patch names, from the project's files
 *   { type: 'answered', ask, answer }    the answer to an `aside` request
 *   { type: 'kept', node, hash, seconds, past?, held? }    the project keeps the sound `node` made, or the one of its sounds that was asked for
 *   { type: 'decoded', hash, sound | why, absent? | lost }    a sound the song plays, decoded off this thread; `absent`: not read yet; `lost`: the project does not hold its file
 *   { type: 'song', hash, news }    what was read of a song a player plays (`webWaves.ts`): a part a block goes to the engine
 *   { type: 'waved', line }    a line for every client: a song was looked at
 *   { type: 'input', now, devices }    the page's sound input that is open, and those there are (`webInputs.ts`)
 *   { type: 'pictures', port | why }    the worker that makes the pictures is at the other end of `port`, or it stopped
 *   { type: 'machines', names }    the MIDI outputs `midi.out` nodes can play
 * and to it:
 *   { type: 'booted', problems, stamped } | { type: 'failed', reasons }
 *                                `failed` also comes later, once, if the engine stops (a trap):
 *                                from then on every block is silence, every request is refused
 *                                with why, and every question asked of it is answered with `why`
 *   { type: 'keep', stamped }    an edit's stamped lines, ops of the song, or changes of the project's own kinds, to append to the project's log
 *   { type: 'made', piece }    a piece of sound a node made, to put together and keep (`webMade.ts`)
 *   { type: 'sent', at, said }    what `midi.out` nodes said in the block that begins at `at` of the page's sound (`webMachines.ts`)
 *   { type: 'snapshot', ask, patch, layout, song, own }    the answer to `snapshot`; with
 *                                no `ask`, the project just before a destructive edit
 *   { type: 'restored', ask, why }    the answer to `restore`; `why` is null when it was done
 *   { type: 'snapshot', ask, why }    `snapshot` asked of an engine that is not up or stopped
 *   { type: 'aside', ask, line, context }    a request about blobs, for the main thread to answer
 *   { type: 'lacking', hashes }    the patch names blobs the engine lacks; `booted` says them too
 *   { type: 'addons', chosen }    which add-ons are on now, to keep in this browser
 *   { type: 'pictures' }    the patch has pictures: a worker is to make them (`pictureLink.ts`)
 *   { type: 'sounds', hashes }    the song plays sounds to decode; `booted` says them too
 *   { type: 'songs', hashes }    players name songs to read; `booted` says them too
 */

import type { Addon } from '../protocol';
import { bootProject, type ProjectStart } from './webBoot';
import { WebHub, lackingOf, servePort, snapshotOf } from './webDoor';
import type { BlobAnswer } from './webBlobs';
import type { MadeSound } from './webMade';
import type { InputDevice, InputNow } from './webInputs';
import { PictureLink } from './pictureLink';
import { BLOCK, GuardedEngine, WebEngine, modulesFor, type DecodedSound, type SongNews, type WebKind } from './webEngine';

/**
 * The AudioWorklet's own globals, read from the scope rather than declared
 * globally, so that this file needs no declarations of another worklet's.
 */
interface WorkletScope {
    AudioWorkletProcessor: new () => { readonly port: MessagePort };
    registerProcessor(name: string, processor: new () => unknown): void;
    sampleRate: number;
    currentTime: number;
}
const scope = globalThis as unknown as WorkletScope;

interface Boot {
    type: 'boot';
    engine: ArrayBuffer;
    addons: Addon[];
    chosen: string;
    /** The hashes of the sounds that ship with Openjammer. */
    shipped: string[];
    kinds: WebKind[];
    start: ProjectStart;
    peer: string;
    readOnly: boolean;
    word: string;
    latencyMs: number;
}

type Message =
    | Boot
    | { type: 'connect'; port: MessagePort }
    | { type: 'addons'; chosen: string }
    | { type: 'sound'; running: boolean; latencyMs: number }
    | { type: 'snapshot'; ask: number; render?: boolean }
    | { type: 'restore'; ask: number; patch: string; layout: string; song?: string; own?: string }
    | { type: 'give'; hash: string; bytes: Uint8Array }
    | { type: 'pictures'; port?: MessagePort; why?: string }
    | { type: 'videos'; names: string[] }
    | { type: 'machines'; names: readonly string[] }
    | { type: 'input'; now: InputNow | null; devices: InputDevice[] }
    | { type: 'kept'; node: string; hash: string; seconds: number; past?: MadeSound['past']; held?: number }
    | { type: 'answered'; ask: number; answer: BlobAnswer }
    | { type: 'song'; hash: string; news: SongNews }
    | { type: 'waved'; line: string }
    | { type: 'decoded'; hash: string; sound?: DecodedSound; why?: string; absent?: true; lost?: true };

/** A destructive edit keeps the project from before it at most this often, so one delete of many nodes is one version. */
const BEFORE_EVERY_MS = 5_000;

/** What a stopped engine gives: made once, since `process` makes nothing. */
const NOTHING = new Float32Array(0);

class OjWebProcessor extends scope.AudioWorkletProcessor {
    private engine: GuardedEngine | null = null;
    /** Why the engine stopped or did not start, once it did. */
    private why: string | null = null;
    private hub: WebHub | null = null;
    /** The engine with the one that makes its pictures: everything but the sound goes through it. */
    private pictures: PictureLink | null = null;
    private played = 0;
    private running = false;
    private latencyMs = 0;
    /** Which add-ons are on, as the browser keeps it. */
    private chosen = '';
    /** Requests about blobs sent to the main thread, waiting for their answer. */
    private asked = new Map<number, (answer: BlobAnswer) => void>();
    private asks = 0;
    /** What was read of songs, waiting for its block: a part is copied into the engine, and one is all a block has time for. */
    private songs: { hash: string; news: SongNews }[] = [];
    /** Clients that connected before the engine was up: they are let in once it is. */
    private waiting: MessagePort[] = [];

    constructor() {
        super();
        this.port.onmessage = (event: MessageEvent<Message>) => {
            try {
                this.message(event.data);
            } catch (error) {
                // Nothing here throws but the engine; a message that finds it broken stops it.
                if (this.engine) this.engine.stop(error);
                else this.stopped(error instanceof Error ? error.message : String(error));
            }
        };
    }

    /** The engine stopped, or never started: say it once, and answer everyone who waits. */
    private stopped(why: string): void {
        if (this.why !== null) return;
        this.why = why;
        this.port.postMessage({ type: 'failed', reasons: [why] });
        for (const resolve of this.asked.values()) resolve({ text: `why ${why}\nrefused` });
        this.asked.clear();
        for (const port of this.waiting) port.close();
        this.waiting = [];
    }

    private message(data: Message): void {
        if (data.type === 'boot') this.boot(data);
        else if (data.type === 'connect') this.connect(data.port);
        else if (data.type === 'addons') {
            this.chosen = data.chosen;
            this.hub?.addonsChanged();
        }
        else if (data.type === 'sound') {
            const changed = this.running !== data.running || this.latencyMs !== data.latencyMs;
            this.running = data.running;
            this.latencyMs = data.latencyMs;
            this.pictures?.sounds(data.running);
            if (changed) this.hub?.soundChanged();
        } else if (data.type === 'snapshot') {
            // Taken first, then checked: a snapshot of an engine that stopped while saying it is no snapshot.
            // A pass that ended is put in the song first, so the version holds it.
            if (this.why === null) this.hub?.settle(!data.render);
            const taken = this.engine && this.why === null ? snapshotOf(this.engine) : null;
            if (taken && this.why === null) this.port.postMessage({ type: 'snapshot', ask: data.ask, ...taken });
            else this.port.postMessage({ type: 'snapshot', ask: data.ask, why: this.why ?? 'the engine is not up' });
        } else if (data.type === 'give') {
            const said = this.pictures?.give(data.hash, data.bytes) ?? 'refused';
            if (said !== 'ok') this.port.postMessage({ type: 'problem', text: `blob ${data.hash}: ${said.replace(/\nrefused$/, '')}` });
        } else if (data.type === 'kept') this.hub?.made(data);
        else if (data.type === 'decoded' && data.lost) this.hub?.fileLost(data.hash);
        else if (data.type === 'decoded') {
            const given = data.sound && this.pictures ? this.pictures.giveSound(data.hash, data.sound) : `why ${data.why ?? 'it could not be decoded'}`;
            // Refused (no room for it): said, and not decoded again at every edit.
            if (given !== 'ok') this.engine?.unplayable(data.hash, given.replace(/^why |\nrefused$/g, ''), data.absent);
        } else if (data.type === 'song') this.song(data.hash, data.news);
        else if (data.type === 'waved') this.hub?.said([data.line]);
        else if (data.type === 'pictures') {
            if (data.port) this.pictures?.connect(data.port);
            else this.pictures?.ended(data.why ?? 'the browser did not say why');
        } else if (data.type === 'videos') this.hub?.videosAre(data.names);
        else if (data.type === 'machines') this.engine?.say(['machines', ...data.names].join('\n'));
        else if (data.type === 'input') this.hub?.inputIs(data.now, data.devices);
        else if (data.type === 'answered') {
            this.asked.get(data.ask)?.(data.answer);
            this.asked.delete(data.ask);
        } else if (data.type === 'restore') {
            const why = this.why ?? (this.hub ? this.hub.restore(data.patch, data.layout, data.song ?? '', data.own ?? '') : 'the engine is not up');
            this.port.postMessage({ type: 'restored', ask: data.ask, why });
        }
    }

    /**
     * What was read of a song. Its head goes in at once, so the engine no
     * longer asks for it; the rest a block at a time (`process`).
     */
    private song(hash: string, news: SongNews): void {
        if ('lost' in news) this.hub?.fileLost(hash);
        else if ('rate' in news) {
            // Read again: what is left of the time before is let go.
            this.songs = this.songs.filter((song) => song.hash !== hash);
            this.engine?.giveSong(hash, news);
        } else this.songs.push({ hash, news });
    }

    private boot(boot: Boot): void {
        try {
            const raw = new WebEngine(boot.engine);
            const problems = raw.loadKinds(modulesFor(boot.kinds, 'sound'));
            const booted = bootProject(raw, boot.start, boot.peer, scope.sampleRate);
            // From here on the engine is asked only through its guard: a trap stops it for good, and says so.
            const engine = new GuardedEngine(raw, (why) => this.stopped(why));
            problems.push(...booted.problems);
            let running = booted.running;
            let before = -Infinity;
            this.engine = engine;
            this.latencyMs = boot.latencyMs;
            this.chosen = boot.chosen;
            const pictures = new PictureLink(
                engine,
                scope.sampleRate,
                () => this.port.postMessage({ type: 'pictures' }),
                (lines) => this.hub?.said(lines),
            );
            pictures.sounds(this.running);
            this.pictures = pictures;
            this.hub = new WebHub(
                pictures,
                boot.word,
                () => ({ rate: scope.sampleRate, running: this.running, latencyMs: this.latencyMs, played: this.played }),
                {
                    readOnly: boot.readOnly,
                    keep: (stamped) => this.port.postMessage({ type: 'keep', stamped }),
                    // A patch that did not compile runs once an edit mends it.
                    edited: () => {
                        if (!running) running = engine.say(`run ${scope.sampleRate} sound`).endsWith('ok');
                    },
                    aside: (line, context) =>
                        new Promise<BlobAnswer>((resolve) => {
                            const ask = ++this.asks;
                            this.asked.set(ask, resolve);
                            this.port.postMessage({ type: 'aside', ask, line, context });
                        }),
                    addons: {
                        all: boot.addons,
                        get: () => this.chosen,
                        set: (chosen) => {
                            this.chosen = chosen;
                            this.port.postMessage({ type: 'addons', chosen });
                        },
                    },
                    shipped: new Set(boot.shipped),
                    lacking: (hashes) => this.port.postMessage({ type: 'lacking', hashes }),
                    sounds: (hashes) => this.port.postMessage({ type: 'sounds', hashes }),
                    songs: (hashes) => this.port.postMessage({ type: 'songs', hashes }),
                    before: () => {
                        const now = Date.now();
                        if (now - before < BEFORE_EVERY_MS) return;
                        before = now;
                        // As for `snapshot`: one taken while the engine stopped is not posted.
                        const taken = snapshotOf(engine);
                        if (this.why === null) this.port.postMessage({ type: 'snapshot', ...taken });
                    },
                },
            );
            this.port.postMessage({ type: 'booted', problems, stamped: booted.stamped, ...lackingOf(engine) });
            for (const port of this.waiting) this.connect(port);
            this.waiting = [];
        } catch (error) {
            this.engine = null;
            this.hub = null;
            this.pictures = null;
            this.stopped(error instanceof Error ? error.message : String(error));
        }
    }

    private connect(port: MessagePort): void {
        const hub = this.hub;
        if (this.why !== null) {
            // No engine to talk to: the client hears its channel close.
            port.close();
            return;
        }
        if (!hub) {
            this.waiting.push(port);
            return;
        }
        servePort(hub, port);
    }

    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
        const engine = this.engine;
        const out = outputs[0];
        if (!engine || !out?.length) return true;
        const frames = Math.min(out[0]!.length, BLOCK);
        // Null once the engine stopped: silence, and the page was told.
        const heard = engine.block(frames, inputs[0]);
        const samples = heard?.samples ?? NOTHING;
        const channels = heard?.channels ?? 0;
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
        // What a node recorded leaves this thread as it is made.
        for (let piece = engine.made(); piece; piece = engine.made()) this.port.postMessage({ type: 'made', piece }, [piece.buffer]);
        // And what is for a synthesizer, to be sent when this block is heard.
        const said = engine.sent();
        if (said) this.port.postMessage({ type: 'sent', at: scope.currentTime, said }, [said.buffer]);
        this.played += frames;
        const song = this.songs.shift();
        if (song) engine.giveSong(song.hash, song.news);
        this.pictures?.ran();
        this.hub?.tick(frames, scope.sampleRate);
        return true;
    }
}

scope.registerProcessor('oj-web', OjWebProcessor);
