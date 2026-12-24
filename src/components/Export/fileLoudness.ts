/** How loud a finished file is, in LUFS: worked out a stretch at a time, so that nothing on the page waits. */

import { Loudness } from '../../core/loudness';
import { readSound } from '../../core/readSound';

/** `null` for silence, and for a file that cannot be read. */
export async function fileLoudness(file: ArrayBuffer): Promise<number | null> {
    try {
        const { rate, channels: sides } = await readSound(new Uint8Array(file));
        const loudness = new Loudness(rate, sides.length);
        const { length } = sides[0]!;
        for (let from = 0; from < length; from += rate) {
            const samples = new Float32Array(Math.min(rate, length - from) * sides.length);
            sides.forEach((side, at) => {
                for (let k = 0; k * sides.length < samples.length; k += 1) samples[k * sides.length + at] = side[from + k]!;
            });
            loudness.push(samples);
            await new Promise((resolve) => setTimeout(resolve));
        }
        return loudness.lufs;
    } catch {
        return null;
    }
}
