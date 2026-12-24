/**
 * The sound the patch makes to be kept (a recorder's take, a
 * stretch of what a speaker played), put together on
 * the main thread. The audio thread hands it over a piece at a time
 * (`core/oj-web/src/pieces.rs`) and never holds or hashes a long sound. Each
 * piece is a line, `<node> <number> <channels> <rate> more|end|gone` and the
 * name of its file when that is not its node's (behind it, of what a speaker
 * played, the frame it ended at and the bars a press asked for), then its samples as a WAV file
 * holds them, so a file is a head and its pieces. A sound a node holds that was
 * asked for (`take`, a layer of a looper) comes the same way
 * (`WebEngine.takeSound`), numbered `held<n>`, with which one it is and how many
 * beats it has (0 when that is not known) behind the line.
 */

import { wavHead, withBeats } from '../coreSamples';
import { decodeUtf8 } from './utf8';

/** A sound a node made: a WAV file of 32-bit floats, the same bytes `oj` makes of the same samples. */
export interface MadeSound {
    node: string;
    bytes: Uint8Array;
    seconds: number;
    /** What the file is called, the number a speaker's `keep` was answered with, the frame of the engine it ended at, and how many bars a press on its `keep` input asked for. */
    past?: { name: string; number: number; until: number; keep?: number };
    /** Which of the sounds the node holds it is, when it was asked for. */
    held?: number;
}

/** Puts the pieces together and hands on each sound that is whole, one after another in the order they ended. */
export class MadeSounds {
    /** The pieces of each sound that is not whole yet, by its number. */
    private readonly coming = new Map<string, Uint8Array[]>();
    private last: Promise<void> = Promise.resolve();
    private readonly whole: (sound: MadeSound) => Promise<void>;

    constructor(whole: (sound: MadeSound) => Promise<void>) {
        this.whole = whole;
    }

    /** Take the next piece, as the engine gave it. */
    take(piece: Uint8Array): void {
        const end = piece.indexOf(10);
        const [node = '', number = '', channels = '', rate = '', then, what, until, keep] = decodeUtf8(piece.subarray(0, end)).split(' ');
        const parts = this.coming.get(number) ?? [];
        parts.push(piece.subarray(end + 1));
        if (then === 'more') {
            this.coming.set(number, parts);
            return;
        }
        this.coming.delete(number);
        if (then !== 'end') return;
        const length = parts.reduce((sum, part) => sum + part.length, 0);
        const bytes = new Uint8Array(44 + length);
        bytes.set(wavHead(length, Number(channels), Number(rate)));
        let at = 44;
        for (const part of parts) {
            bytes.set(part, at);
            at += part.length;
        }
        const seconds = length / (4 * Number(channels)) / Number(rate);
        const held = number.startsWith('held');
        const asked = held ? { held: Number(what) } : what ? { past: { name: what, number: Number(number), until: Number(until), ...(keep ? { keep: Number(keep) } : {}) } } : {};
        this.last = this.last.then(() => this.whole({ node, bytes: held ? withBeats(bytes, Number(until), seconds) : bytes, seconds, ...asked })).catch((error: unknown) => console.warn(`[core] what ${node} recorded could not be kept:`, error));
    }
}
