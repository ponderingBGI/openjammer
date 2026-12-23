/**
 * The worker that makes a page's pictures (`pictureEngine.ts`), seen from the
 * main thread: started when the audio thread says the patch has any, given
 * the bytes it lacks, and asked for the pictures the page shows. A picture
 * that is followed comes when it changed and the last one was drawn, never
 * more often than the screen draws.
 */

import type { PictureSource, ShownPicture } from '../corePictureFeed';
import type { BlobAnswer } from './webBlobs';
import { makeWorker, type WorkerMaker } from './webDecode';
import { WebCameras, type CameraDoor } from './webCameras';
import type { WebKind } from './webEngine';
import type { PageAsks, PageHears } from './pictureEngine';

export class WebPictures implements PictureSource {
    private readonly engine: ArrayBuffer;
    private readonly kinds: readonly WebKind[];
    private readonly bytes: (hash: string) => Promise<Uint8Array | null>;
    private readonly make: WorkerMaker;
    private readonly door: CameraDoor | undefined;
    /** The page's cameras, once a node wants one. */
    private cameras: WebCameras | null = null;
    /** Hears the names of the cameras. */
    named: (names: string[]) => void = () => undefined;
    private worker: Worker | null = null;
    /** Tells the pictures of one worker from the next one's: each counts from 1. */
    private workers = 0;
    private ids = 0;
    private readonly followed = new Map<number, { ref: string; side: number; hear: (picture: ShownPicture) => void }>();
    private readonly asked = new Map<number, { line: string; done: (answer: BlobAnswer) => void }>();

    constructor(engine: ArrayBuffer, kinds: readonly WebKind[], bytes: (hash: string) => Promise<Uint8Array | null>, make: WorkerMaker = makeWorker, door?: CameraDoor) {
        this.engine = engine;
        this.kinds = kinds;
        this.bytes = bytes;
        this.make = make;
        this.door = door;
    }

    /** Start the worker: `up` hands its port to the audio thread, `ended` says why it is gone. */
    start(up: (port: MessagePort) => void, ended: (why: string) => void): void {
        this.close();
        let worker: Worker;
        try {
            worker = this.make();
        } catch (error) {
            ended(error instanceof Error ? error.message : String(error));
            return;
        }
        this.worker = worker;
        this.workers++;
        worker.onmessage = (event: MessageEvent<PageHears>) => this.hear(event.data);
        worker.onerror = (event) => {
            event.preventDefault();
            this.close();
            ended(event.message || 'the browser did not say why');
        };
        const channel = new MessageChannel();
        const engine = this.engine.slice(0);
        worker.postMessage({ type: 'pictures', engine, kinds: this.kinds, port: channel.port1 }, [engine, channel.port1]);
        for (const [id, { ref, side }] of this.followed) this.say({ type: 'follow', id, ref, side });
        up(channel.port2);
    }

    follow(ref: string, side: number, hear: (picture: ShownPicture) => void): () => void {
        const id = ++this.ids;
        this.followed.set(id, { ref, side, hear });
        this.say({ type: 'follow', id, ref, side });
        return () => {
            this.followed.delete(id);
            this.say({ type: 'leave', id });
        };
    }

    /** Answer a `pixels` line. Before the worker is up no picture was made. */
    answer(line: string): Promise<BlobAnswer> {
        if (!this.worker) return Promise.resolve(none(line));
        return new Promise((done) => {
            const id = ++this.ids;
            this.asked.set(id, { line, done });
            this.say({ type: 'ask', id, line });
        });
    }

    close(): void {
        this.worker?.terminate();
        this.worker = null;
        this.cameras?.close();
        this.cameras = null;
        for (const { line, done } of this.asked.values()) done(none(line));
        this.asked.clear();
    }

    private say(message: PageAsks, transfer: Transferable[] = []): void {
        this.worker?.postMessage(message, transfer);
    }

    private hear(said: PageHears): void {
        if (said.type === 'answer') {
            this.asked.get(said.id)?.done({ text: said.text });
            this.asked.delete(said.id);
        } else if (said.type === 'lacking') {
            for (const hash of said.hashes) void this.give(hash);
        } else if (said.type === 'cameras') {
            this.cameras ??= new WebCameras((message, transfer) => this.say(message, transfer), (names) => this.named(names), this.door);
            this.cameras.want(said.wants);
        } else if (said.type === 'took') {
            this.cameras?.took(said.node);
        } else {
            const { id, width, height, rgba } = said;
            this.followed.get(id)?.hear(width && height ? { width, height, rgba, mark: `${this.workers}:${said.mark}` } : 'empty');
            requestAnimationFrame(() => this.say({ type: 'seen', id }));
        }
    }

    private async give(hash: string): Promise<void> {
        // A copy goes: the page may hold these bytes in memory.
        const bytes = (await this.bytes(hash))?.slice();
        if (bytes) this.say({ type: 'give', hash, bytes }, [bytes.buffer]);
    }
}

const none = (line: string): BlobAnswer => ({ text: `pixels ${line.split(/\s+/)[1] ?? ''} 0x0\nok` });
