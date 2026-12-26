/**
 * Plays a sound over the engine's main output, beside the patch (`pour
 * heard`): on the desktop it comes out where the music does, by the card the
 * engine has open, and the webview is asked for no sound of its own.
 */

import { base64 } from '../ai/voice/ear';
import type { CoreSession } from './CoreSession';
import type { FileRead } from './web/soundFiles';

/** So much is given ahead, in seconds: enough for a page that is busy, and little to take back. */
const AHEAD_S = 0.6;
const PIECE_S = 0.2;
const EVERY_MS = 100;

/** The samples around `at` as one curve, so that a song of another rate keeps its highs. */
function between(sound: Float32Array, at: number): number {
    const n = Math.floor(at);
    const t = at - n;
    const [a, b, c, d] = [sound[n - 1] ?? 0, sound[n] ?? 0, sound[n + 1] ?? 0, sound[n + 2] ?? 0];
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

export interface EngineVoice {
    /** How much of it has been heard, 0 to 1. */
    heard: () => number;
    from: (part: number) => Promise<void>;
    end: () => void;
}

/** Null when the engine takes none. */
export async function engineVoice(session: Pick<CoreSession, 'pour'>, { rate: own, channels }: FileRead, level: () => number, ended: () => void): Promise<EngineVoice | null> {
    const there = await session.pour('heard').catch(() => null);
    if (!there || !channels[0]?.length) return null;
    const { rate } = there;
    const [left, right = left] = channels as [Float32Array, Float32Array?];
    const step = own / rate;
    const length = Math.floor(left.length / step);
    /** The next frame to give, and which run of it this is. */
    let next = 0;
    let run = 0;
    let waits = 0;
    let toldAt = 0;
    const hush = () => void session.pour('heard', 'stop').catch(() => null);

    const piece = (from: number, frames: number) => {
        const both = new Float32Array(frames * 2);
        const loud = level();
        for (let i = 0; i < frames; i++) {
            const at = (from + i) * step;
            both[i * 2] = between(left, at) * loud;
            both[i * 2 + 1] = right === left ? both[i * 2]! : between(right, at) * loud;
        }
        return base64(new Uint8Array(both.buffer));
    };
    /** How many frames wait now, as far as is known. */
    const waiting = () => Math.max(0, waits - ((performance.now() - toldAt) / 1000) * rate);

    async function give(mine: number): Promise<void> {
        while (mine === run) {
            while (mine === run && next < length && waiting() < AHEAD_S * rate) {
                const frames = Math.min(Math.round(PIECE_S * rate), length - next);
                const said = await session.pour('heard', piece(next, frames)).catch(() => null);
                if (mine !== run) return;
                if (!said) return ended();
                next += frames;
                [waits, toldAt] = [said.waits, performance.now()];
            }
            if (next >= length && waiting() === 0) return ended();
            await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
        }
    }

    return {
        heard: () => (next - waiting()) / length,
        async from(part) {
            const mine = ++run;
            await session.pour('heard', 'stop').catch(() => null);
            if (mine !== run) return;
            [next, waits] = [Math.floor(Math.max(0, Math.min(1, part)) * length), 0];
            void give(mine);
        },
        end() {
            run++;
            hush();
        },
    };
}
