/** A track of sound as one wave, for its card on the canvas. */

import { hexPeaksWindow } from '../utils/audioMetadata';
import type { Arrangement, ArrangementTrack } from './types';

/** From where to where in the song the clips of `track` reach. */
export function reach(track: ArrangementTrack): { start: number; end: number } {
    return {
        start: Math.min(...track.clips.map((clip) => clip.startTick)),
        end: Math.max(...track.clips.map((clip) => clip.startTick + clip.lengthTick)),
    };
}

/** What the clips of `track` sound like from its first to its last, one `[min, max]` pair for each of `columns`. */
export function trackPeaks({ sources, tempoBpm, ppq = 960 }: Pick<Arrangement, 'sources' | 'tempoBpm' | 'ppq'>, track: ArrangementTrack, columns: number): Float32Array {
    const { start, end } = reach(track);
    const out = new Float32Array(columns * 2);
    const secondsPerTick = 60 / tempoBpm / ppq;
    for (const clip of track.clips) {
        const source = sources?.[clip.sourceId];
        if (clip.mute || source?.kind !== 'audio' || !source.peaks) continue;
        const wave = hexPeaksWindow(source.peaks, source.frames, clip.sourceStart ?? 0, clip.lengthTick * secondsPerTick * source.sampleRate);
        const parts = wave.length / 2;
        const from = ((clip.startTick - start) / (end - start)) * columns;
        const width = (clip.lengthTick / (end - start)) * columns;
        for (let x = Math.floor(from); x < Math.min(columns, from + width); x++) {
            const part = Math.min(parts - 1, Math.max(0, Math.floor(((x - from) / width) * parts)));
            const most = Math.max(out[x * 2 + 1]!, wave[part * 2 + 1]! * (clip.gain ?? 1));
            out[x * 2] = -most;
            out[x * 2 + 1] = most;
        }
    }
    return out;
}
