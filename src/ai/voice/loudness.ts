/** How loud somebody is, from the sound itself: the string that stands for them moves with it. */

const PART_S = 0.05;
/** Softer than this is nothing said. */
const SPOKEN = 0.004;

const power = (sound: Float32Array): number => (sound.length ? sound.reduce((sum, x) => sum + x * x, 0) / sound.length : 0);
/** Ears hear loudness much as its root: a quiet voice moves the string too. */
export const seen = (sound: Float32Array): number => Math.min(1, 2.4 * power(sound) ** 0.25);

export interface Saying {
    add: (sound: Float32Array, rate: number) => void;
    /** What is still to come is not heard. */
    hush: () => void;
    /** How loud it is at this moment, 0 to 1. */
    level: () => number;
    /** Whether anything of it is heard, or was within the last `after` milliseconds. */
    heard: (after?: number) => boolean;
}

/** A voice that comes in pieces, sooner than they are heard: they are heard one after the other. */
export function saying(): Saying {
    let parts: Array<{ until: number; level: number }> = [];
    let ends = 0;
    let last = -Infinity;
    return {
        add: (sound, rate) => {
            ends = Math.max(ends, performance.now());
            const size = Math.max(1, Math.round(PART_S * rate));
            for (let at = 0; at < sound.length; at += size) {
                const part = sound.subarray(at, at + size);
                ends += (part.length / rate) * 1000;
                parts.push({ until: ends, level: seen(part) });
                if (Math.sqrt(power(part)) > SPOKEN) last = ends;
            }
        },
        hush: () => {
            parts = [];
            ends = 0;
            last = -Infinity;
        },
        level: () => {
            const now = performance.now();
            const at = parts.findIndex(({ until }) => until > now);
            parts = at < 0 ? [] : parts.slice(at);
            return parts[0]?.level ?? 0;
        },
        heard: (after = 0) => performance.now() < last + after,
    };
}
