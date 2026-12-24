/**
 * What a page does off the audio thread (plan step A13, step 7), each in a
 * worker of its own. One decodes the sounds the song plays, with their peaks,
 * for the engine that plays (`webCore.ts` gives them to it decoded), and one
 * reads the songs that players play (`webWaves.ts`), both with the module that
 * reads sound files (`soundFiles.ts`). With a second engine, one renders the
 * song to a file (`webRenderJob.ts`) as fast as it can while the page plays
 * on, and one makes the patch's pictures as it plays (`pictureEngine.ts`).
 *
 * Like the audio thread it reaches nothing outside the page: the engine and
 * the kinds are made with no imports, and the few ways a worker has to the
 * network are taken away before any message is read. Its bytes come from
 * the main thread, which checked each against its hash; a render's file goes
 * back to the main thread, which hands it to the person as a download.
 *
 * Messages, from the main thread:
 *   { type: 'decode', id, files, hash, bytes }     `files`, what reads them, only with the first
 *   { type: 'read', id, files, bytes }             read any sound file (`readSound.ts`), `files` only with the first
 *   { type: 'render', engine, files, job }         one render per worker, `files` when it reads any; ended by terminate()
 *   WaveJob (`webWaves.ts`)                        read a song; `files` only with the first
 *   { type: 'kinds', engine, kinds }               what the kinds are, before a project opens (`engineKinds`)
 *   { type: 'pictures', engine, kinds, port }      make the pictures of the patch the audio thread says on `port`;
 *                                                  then PageAsks (`pictureEngine.ts`)
 * and to it:
 *   { type: 'decoded', id, line, sound } | { type: 'decoded', id, why }
 *   { type: 'read', id, read } | { type: 'read', id, why }
 *   WaveSaid (`webWaves.ts`), several for one job
 *   { type: 'kinds', answer } | { type: 'kinds', why }
 *   RenderNews (`webRenderJob.ts`), PageHears (`pictureEngine.ts`)
 */

import { SoundFiles, type FileRead } from './soundFiles';
import { WebEngine, kindsAnswer, type DecodedSound, type WebKind } from './webEngine';
import { PictureEngine, cameraPixels, decodePhoto, type PageAsks } from './pictureEngine';
import type { WaveJob, WaveSaid } from './webWaves';
import { runRender, type RenderJob, type RenderNews } from './webRenderJob';

interface WorkerScope {
    onmessage: ((event: MessageEvent<Message>) => void | Promise<void>) | null;
    postMessage(message: unknown, transfer?: Transferable[]): void;
}
const scope = globalThis as unknown as WorkerScope & Record<string, unknown>;

// No door to the network: what a worker could fetch with is gone before any bytes run.
for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'importScripts']) {
    try {
        Object.defineProperty(scope, name, { value: undefined, writable: false, configurable: false });
    } catch {
        // Already not there.
    }
}

type Message =
    | WaveJob
    | { type: 'decode'; id: number; files?: ArrayBuffer; hash: string; bytes: Uint8Array }
    | { type: 'read'; id: number; files?: ArrayBuffer; bytes: Uint8Array }
    | { type: 'render'; engine: ArrayBuffer; files?: ArrayBuffer; job: RenderJob }
    | { type: 'kinds'; engine: ArrayBuffer; kinds: WebKind[] }
    | { type: 'pictures'; engine: ArrayBuffer; kinds: WebKind[]; port: MessagePort };

export type Decoded = { type: 'decoded'; id: number; line: string; sound: DecodedSound } | { type: 'decoded'; id: number; why: string };

/** A sound file read, or why it cannot be. */
export type ReadSaid = { type: 'read'; id: number; read: FileRead } | { type: 'read'; id: number; why: string };

/** The engine's `kinds` answer, or why there is none. */
export type KindsSaid = { type: 'kinds'; answer: string } | { type: 'kinds'; why: string };

let files: SoundFiles | null = null;

/** What reads files in this worker, made of the module that came with the first message. */
function filesOf(module: ArrayBuffer | undefined): SoundFiles {
    if (module) files = new SoundFiles(module);
    if (!files) throw new Error('nothing was given to read files with');
    return files;
}

/** Make pictures from now on. What it throws ends the worker's work, and the page hears it as the worker's error. */
function makePictures({ engine, kinds, port }: Extract<Message, { type: 'pictures' }>): void {
    const pictures = new PictureEngine(engine, kinds, {
        sound: (message, transfer) => port.postMessage(message, transfer ?? []),
        page: (message, transfer) => scope.postMessage(message, transfer ?? []),
        photo: decodePhoto,
        camera: cameraPixels,
    });
    port.onmessage = (event) => pictures.hear(event.data);
    scope.onmessage = (event) => pictures.ask(event.data as unknown as PageAsks);
}

scope.onmessage = async (event) => {
    const data = event.data;
    if (data.type === 'pictures') return makePictures(data);
    try {
        if (data.type === 'decode') {
            const decoded = filesOf(data.files).decode(data.hash, data.bytes);
            if ('why' in decoded) scope.postMessage({ type: 'decoded', id: data.id, why: decoded.why } satisfies Decoded);
            else scope.postMessage({ type: 'decoded', id: data.id, ...decoded } satisfies Decoded, [decoded.sound.samples.buffer]);
        } else if (data.type === 'read') {
            const read = filesOf(data.files).read(data.bytes);
            if ('why' in read) scope.postMessage({ type: 'read', id: data.id, why: read.why } satisfies ReadSaid);
            else scope.postMessage({ type: 'read', id: data.id, read } satisfies ReadSaid, read.channels[0] ? [read.channels[0].buffer] : []);
        } else if (data.type === 'wave') {
            for (const { news, lines } of filesOf(data.files).readSong(data.hash, data.bytes)) {
                const part = 'part' in news ? news.part : null;
                if (part && !data.play) continue;
                scope.postMessage({ type: 'wave', news, lines } satisfies WaveSaid, part ? [part.buffer] : []);
            }
        } else if (data.type === 'render') {
            await runRender(new WebEngine(data.engine), data.files ? new SoundFiles(data.files) : null, data.job, (news, transfer) => scope.postMessage(news, transfer ?? []));
        } else if (data.type === 'kinds') {
            scope.postMessage({ type: 'kinds', answer: kindsAnswer(data.engine, data.kinds) } satisfies KindsSaid);
        }
    } catch (error) {
        // A trap is most often memory the engine could not grow: a song's sounds, decoded, past what a page holds.
        const why = error instanceof WebAssembly.RuntimeError ? `the engine stopped (${error.message}); a long song's sounds may need more memory than a page has` : error instanceof Error ? error.message : String(error);
        if (data.type === 'decode') scope.postMessage({ type: 'decoded', id: data.id, why } satisfies Decoded);
        else if (data.type === 'read') scope.postMessage({ type: 'read', id: data.id, why } satisfies ReadSaid);
        else if (data.type === 'wave') scope.postMessage({ type: 'wave', news: { why } } satisfies WaveSaid);
        else if (data.type === 'kinds') scope.postMessage({ type: 'kinds', why } satisfies KindsSaid);
        else scope.postMessage({ type: 'failed', why, notes: [] } satisfies RenderNews);
    }
};
