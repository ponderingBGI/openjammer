/**
 * The pictures of a page are made by a second engine, in a worker
 * (`core/oj-web/src/split.rs`): a picture takes longer than a block of sound
 * lasts. This is the audio thread's end of the port between the two. It
 * says every edit on to the worker, then the ticks that are due, one message
 * at a time, and takes what they gave. The sound never waits: while an answer
 * is on its way the ticks add up.
 *
 * The worker is asked for once the patch has a picture, and never before.
 */

import type { DecodedSound, GuardedEngine } from './webEngine';
import { snapshotOf, type Engine } from './webDoor';

/** From the audio thread to the pictures' worker. An `ArrayBuffer` is the ticks that are due. */
export type ToPictures = ArrayBuffer | { patch: string; own: string; rate: number } | { say: string } | { hash: string; bytes: Uint8Array };
/** And back. An `ArrayBuffer` is what the ticks gave. */
export type FromPictures = ArrayBuffer | { lost: true } | { told: string[] };

/** What the pictures' engine needs not hear: it changes neither the patch, nor a kind. */
const ELSE = /^(layout|song|record|takes|made|transport|news|time|past|told|note|watch|machines|pixels|missing|kinds|parts|leave|patch$|own$|log$|check$)/;

/**
 * Bytes a block's sound waits for at most, when a blob is given while the page
 * sounds. They are only copied, not checked, so a grand piano of 17 MB is there
 * in a tenth of a second.
 */
const PIECE = 512 * 1024;

/** The parts of a `MessagePort` used here. */
interface Port {
    postMessage(message: ToPictures, transfer?: Transferable[]): void;
    onmessage: ((event: MessageEvent<FromPictures>) => void) | null;
}

export class PictureLink implements Engine {
    private readonly engine: GuardedEngine;
    private readonly rate: number;
    private readonly start: () => void;
    private readonly told: (lines: string[]) => void;
    private port: Port | null = null;
    private asked = false;
    /** A message is on its way, and its answer is not here yet. */
    private waits = false;
    /** Blocks until the patch is looked at for pictures: an edit is taken in with the next one. */
    private look = 2;
    /** Bytes only pictures are made of, for a worker that is on its way. */
    private kept: { hash: string; bytes: Uint8Array }[] = [];
    /** Blobs the engine is being given, the first one a piece after each block. */
    private coming: { hash: string; bytes: Uint8Array; at: number }[] = [];
    /** Sounds the song is being given, the same way; what came of one is played. */
    private heard: { hash: string; sound: DecodedSound; at: number }[] = [];
    private sounding = false;
    /** An edit is half made (`hold`): the patch is not what plays, so the worker is given none before it is whole. */
    private holds = false;
    /** What waits for that. */
    private later: (() => void) | null = null;

    constructor(engine: GuardedEngine, rate: number, start: () => void, told: (lines: string[]) => void) {
        this.engine = engine;
        this.rate = rate;
        this.start = start;
        this.told = told;
    }

    say(text: string): string {
        // A note that is played waits for no piece: it would start nothing, and be lost.
        if (this.coming.length && text.startsWith('note ')) while (this.coming.length) this.feed();
        const answer = this.engine.say(text);
        if (!ELSE.test(text) && answer.endsWith('ok')) {
            this.look = 2;
            this.port?.postMessage({ say: text });
            if (text === 'hold' || text === 'go') this.holds = text === 'hold';
            const { later } = this;
            if (later && !this.holds) {
                this.later = null;
                later();
            }
        }
        return answer;
    }

    /** Whether blocks of sound run: a blob then comes in pieces between them, and else at once. */
    sounds(running: boolean): void {
        this.sounding = running;
        while (!running && this.coming.length) this.feed();
        while (!running && this.heard.length) this.feedSound();
    }

    /**
     * Bytes only pictures are made of go on to the worker, not into this
     * engine. To copy megabytes takes longer than a block lasts, so while the
     * page sounds the engine is given them in pieces: `ok` then says that they
     * are on their way.
     */
    give(hash: string, bytes: Uint8Array): string {
        if (this.engine.say(`leave ${hash}`) !== 'ok') {
            if (!this.sounding || bytes.length <= PIECE) return this.engine.give(hash, bytes);
            if (this.coming.some((blob) => blob.hash === hash)) return 'ok';
            // The engine is told of it now, so it never says that it is missing.
            const said = this.engine.givePiece(hash, bytes.length, 0, bytes.subarray(0, PIECE));
            if (said === 'ok') this.coming.push({ hash, bytes, at: PIECE });
            return said;
        }
        if (this.port) this.port.postMessage({ hash, bytes }, [bytes.buffer as ArrayBuffer]);
        else this.kept.push({ hash, bytes });
        return 'ok';
    }

    /** One more piece of the blob that is coming. */
    private feed(): void {
        const blob = this.coming[0]!;
        const said = this.engine.givePiece(blob.hash, blob.bytes.length, blob.at, blob.bytes.subarray(blob.at, blob.at + PIECE));
        blob.at += PIECE;
        if (said !== 'ok') this.told([`problem ${said.replace(/^why |\nrefused$/g, '')}`]);
        if (said !== 'ok' || blob.at >= blob.bytes.length) this.coming.shift();
    }

    takeSound(node: string, number: number): string {
        return this.engine.takeSound(node, number);
    }

    /** A sound of the song goes in as a blob does: in pieces while the page sounds, and `ok` says that it is on its way. */
    giveSound(hash: string, sound: DecodedSound): string {
        if (!this.sounding || sound.samples.byteLength <= PIECE) return this.engine.giveSound(hash, sound);
        const said = this.engine.giveSound(hash, sound, 0, PIECE);
        if (said === 'ok') this.heard.push({ hash, sound, at: PIECE });
        return said;
    }

    /**
     * One more piece of the sound that is coming. Refused, the song let go of
     * it meanwhile: it asks again once it plays it (`missing sound:`).
     */
    private feedSound(): void {
        const { hash, sound, at } = this.heard[0]!;
        const said = this.engine.giveSound(hash, sound, at, PIECE);
        this.heard[0]!.at += PIECE;
        if (said !== 'ok' || at + PIECE >= sound.samples.byteLength) this.heard.shift();
    }

    pixels(): Uint8Array {
        return this.engine.pixels();
    }

    /** The worker is up, at the other end of `port`. */
    connect(port: Port): void {
        if (this.holds) {
            this.later = () => this.connect(port);
            return;
        }
        this.port = port;
        port.onmessage = (event) => this.hear(event.data);
        this.sync();
        for (const given of this.kept.splice(0)) port.postMessage(given, [given.bytes.buffer as ArrayBuffer]);
    }

    /** The worker stopped, or did not start: the sound goes on, and the next edit asks for another. */
    ended(why: string): void {
        this.port = null;
        this.later = null;
        this.asked = false;
        this.told([`failed the pictures stopped: ${why}`]);
    }

    /** After each block of sound. */
    ran(): void {
        // One piece a block, of either.
        if (this.coming.length) this.feed();
        else if (this.heard.length) this.feedSound();
        if (this.look && !--this.look && !this.asked && this.engine.say('parts') === 'ok') {
            this.asked = true;
            this.start();
        }
        if (!this.port || this.waits) return;
        const due = this.engine.asks();
        if (!due) return;
        this.waits = true;
        this.port.postMessage(due.buffer, [due.buffer]);
    }

    /** The whole patch: at the start, and should the worker's ever be another. */
    private sync(): void {
        if (this.holds) {
            this.later = () => this.sync();
            return;
        }
        const { patch, own } = snapshotOf(this.engine);
        this.port?.postMessage({ patch, own, rate: this.rate });
        this.waits = false;
    }

    private hear(said: FromPictures): void {
        if (said instanceof ArrayBuffer) {
            this.waits = false;
            this.engine.take(new Uint8Array(said));
        } else if ('told' in said) this.told(said.told);
        else this.sync();
    }
}
