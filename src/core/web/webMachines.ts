/**
 * Plays synthesizers and drum machines from a page: what the engine's
 * `midi.out` nodes say comes from the audio thread as each block is made, and
 * the browser sends each message when its frame is heard, so that a machine
 * plays with the sound (`core/docs/browser.md`).
 */

import { webOutput } from '../../midi/webMidi';
import { decodeUtf8 } from './utf8';

/** What the page's sound says of its time. */
type Sounding = Pick<AudioContext, 'getOutputTimestamp' | 'currentTime' | 'sampleRate' | 'baseLatency' | 'outputLatency'>;

const [NOTE_OFF, NOTE_ON, CONTROL, BEND] = [0x8, 0x9, 0xb, 0xe];
/** The controllers that hold a key that was let go: the pedal, the sostenuto pedal and the second hold pedal. */
const HOLDING = [64, 66, 69];
/** The controller of the modulation wheel. */
const WHEEL = 1;

/** When what the context plays at `at` is heard, as `performance.now()` counts. */
export function heardAt(context: Sounding, at: number): number {
    const { contextTime = 0, performanceTime = 0 } = context.getOutputTimestamp?.() ?? {};
    // A context that just began to sound has no such time yet.
    if (performanceTime > 0 && contextTime > 0) return performanceTime + (at - contextTime) * 1000;
    return performance.now() + (at - context.currentTime + (context.baseLatency || 0) + (context.outputLatency || 0)) * 1000;
}

/** The message that takes back one that would hold a key or leave the machine out of tune, as `at_rest` in `core/oj-notes/src/out.rs`. */
function atRest([status = 0, first = 0, second = 0]: Uint8Array): Uint8Array | undefined {
    const what = status >> 4;
    if (what === CONTROL && HOLDING.includes(first) && second > 0) return Uint8Array.of(status, first, 0);
    if (what === BEND && (first !== 0 || second !== 64)) return Uint8Array.of(status, 0, 64);
    return undefined;
}

/** What lets go of everything on a machine nobody knows the state of, as `silence` there. */
const silence = (): Uint8Array[] =>
    Array.from({ length: 16 }, (_, channel) => [Uint8Array.of(0xb0 | channel, 64, 0), Uint8Array.of(0xe0 | channel, 0, 64), Uint8Array.of(0xb0 | channel, 123, 0)]).flat();

/** What a machine was told, there or not. */
interface Known {
    /** The keys that are down, each as the message that lets it go. */
    down: Map<string, Uint8Array>;
    /** The last message of each controller, pitch bend and program: it has them again once it is back. */
    set: Map<string, Uint8Array>;
}

export class WebMachines {
    private readonly known = new Map<string, Known>();
    /** The latest time something was sent for. */
    private last = 0;
    private here: ReadonlySet<string> = new Set();
    private readonly context: Sounding;

    constructor(context: Sounding) {
        this.context = context;
    }

    /** The machines that are plugged in now. One that is back is told what it was told before. */
    plugged(ports: readonly string[]): void {
        const before = this.here;
        this.here = new Set(ports);
        for (const [port, known] of this.known) {
            if (!this.here.has(port)) this.rest(known);
            else if (!before.has(port)) this.begin(port, known);
        }
    }

    /** Send what was said in the block that begins at `at`: a line `<frame> <bytes in hex> <port>` for each message. */
    play(at: number, said: Uint8Array): void {
        const begins = heardAt(this.context, at);
        for (const line of decodeUtf8(said).split('\n')) {
            const [, frame, hex, port] = /^(\d+) ([0-9a-f]+) (.+)$/.exec(line) ?? [];
            if (!port) continue;
            const bytes = Uint8Array.from(hex!.match(/../g)!, (byte) => parseInt(byte, 16));
            // What the browser says of its time shakes a little: a key is not let go before it was pressed.
            this.last = Math.max(this.last, begins + (Number(frame) / this.context.sampleRate) * 1000);
            this.keep(port, bytes);
            this.send(port, bytes, this.last);
        }
    }

    /** Let go of every key, pedal, bend and wheel: the sound stops, or the page goes. */
    letGo(): void {
        // Not before the key that is on its way is down.
        const time = Math.max(this.last, performance.now());
        for (const [port, known] of this.known) {
            for (const message of this.rest(known)) this.send(port, message, time);
            for (const [which, [status = 0, first, second = 0]] of known.set) {
                if (status >> 4 !== CONTROL || first !== WHEEL || second === 0) continue;
                this.send(port, Uint8Array.of(status, WHEEL, 0), time);
                known.set.delete(which);
            }
        }
    }

    /** Nothing sounds on it any more: what says so to the machine. */
    private rest({ down, set }: Known): Uint8Array[] {
        const said = [...down.values()];
        down.clear();
        for (const [which, message] of set) {
            const rest = atRest(message);
            if (!rest) continue;
            said.push(rest);
            set.delete(which);
        }
        return said;
    }

    /** It lets go of what a page that ended in the middle of a note left on, and is told what it was told before. */
    private begin(port: string, { set }: Known): void {
        for (const message of [...silence(), ...set.values()]) this.send(port, message);
    }

    private keep(port: string, bytes: Uint8Array): void {
        let known = this.known.get(port);
        if (!known) {
            known = { down: new Map(), set: new Map() };
            this.known.set(port, known);
            this.begin(port, known);
        }
        const [status = 0, first = 0] = bytes;
        const [what, channel] = [status >> 4, status & 0xf];
        if (what === NOTE_ON) known.down.set(`${channel} ${first}`, Uint8Array.of((NOTE_OFF << 4) | channel, first, 0));
        else if (what === NOTE_OFF) known.down.delete(`${channel} ${first}`);
        else known.set.set(what === CONTROL ? `${status} ${first}` : `${status}`, bytes);
    }

    private send(port: string, bytes: Uint8Array, time?: number): void {
        try {
            webOutput(port)?.send(bytes, time);
        } catch {
            // Pulled out in this moment: nobody hears it.
        }
    }
}
