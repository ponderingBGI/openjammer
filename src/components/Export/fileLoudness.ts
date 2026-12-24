/** How loud a finished file is, in LUFS: the browser reads it, a stretch at a time, so that nothing on the page waits. */

import { Loudness } from '../../core/loudness';
import type { Rendered } from '../../core/coreRender';

/** `null` for silence, and for a file this browser cannot read. */
export async function fileLoudness(file: ArrayBuffer, { rate, channels }: Pick<Rendered, 'rate' | 'channels'>): Promise<number | null> {
    try {
        const sound = await new OfflineAudioContext(channels, 1, rate).decodeAudioData(file);
        const loudness = new Loudness(sound.sampleRate, sound.numberOfChannels);
        const sides = Array.from({ length: sound.numberOfChannels }, (_, side) => sound.getChannelData(side));
        const stretch = sound.sampleRate;
        for (let from = 0; from < sound.length; from += stretch) {
            const samples = new Float32Array(Math.min(stretch, sound.length - from) * sides.length);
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
