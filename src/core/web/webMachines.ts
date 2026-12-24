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

const [NOTE_OFF, NOTE_ON] = [0x8, 0x9];

/** When what the context plays at `at` is heard, as `performance.now()` counts. */
export function heardAt(context: Sounding, at: number): number {
    const { contextTime = 0, performanceTime = 0 } = context.getOutputTimestamp?.() ?? {};
    // A context that just began to sound has no such time yet.
    if (performanceTime > 0 && contextTime > 0) return performanceTime + (at - contextTime) * 1000;
    return performance.now() + (at - context.currentTime + (context.baseLatency || 0) + (context.outputLatency || 0)) * 1000;
}

export class WebMachines {
    /** The keys that are down on each machine, each as the message that lets it go. */
    private readonly down = new Map<string, Map<string, Uint8Array>>();
    /** The latest time something was sent for. */
    private last = 0;
    private readonly context: Sounding;

    constructor(context: Sounding) {
        this.context = context;
    }

    /** Send what was said in the block that begins at `at`: a line `<frame> <bytes in hex> <port>` for each message. */
    play(at: number, said: Uint8Array): void {
        const begins = heardAt(this.context, at);
        for (const line of decodeUtf8(said).split('\n')) {
            const [, frame, hex, port] = /^(\d+) ([0-9a-f]+) (.+)$/.exec(line) ?? [];
            if (!port) continue;
            const bytes = Uint8Array.from(hex!.match(/../g)!, (byte) => parseInt(byte, 16));
            const time = begins + (Number(frame) / this.context.sampleRate) * 1000;
            this.last = Math.max(this.last, time);
            this.keep(port, bytes);
            this.send(port, bytes, time);
        }
    }

    /** Let go of every key: the sound stops, or the page goes. */
    letGo(): void {
        // Not before the key that is on its way is down.
        const time = Math.max(this.last, performance.now());
        for (const [port, keys] of this.down) for (const off of keys.values()) this.send(port, off, time);
        this.down.clear();
    }

    private keep(port: string, [status = 0, key = 0]: Uint8Array): void {
        const what = status >> 4;
        if (what !== NOTE_ON && what !== NOTE_OFF) return;
        const keys = this.down.get(port) ?? new Map<string, Uint8Array>();
        this.down.set(port, keys);
        const channel = status & 0xf;
        if (what === NOTE_ON) keys.set(`${channel} ${key}`, Uint8Array.of((NOTE_OFF << 4) | channel, key, 0));
        else keys.delete(`${channel} ${key}`);
    }

    private send(port: string, bytes: Uint8Array, time: number): void {
        try {
            webOutput(port)?.send(bytes, time);
        } catch {
            // Pulled out in this moment: nobody hears it.
        }
    }
}
