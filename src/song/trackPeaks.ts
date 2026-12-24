/** The picture of a clip of sound, and a track of them as one wave, for its card on the canvas. */

import { hexPeaksWindow } from '../utils/audioMetadata';
import { swellAt } from './envelope';
import { framesPerTick } from './loopTempo';
import { lengthOfRound, wrap } from './rounds';
import type { Arrangement, ArrangementClip, ArrangementTrack, AudioSource } from './types';

/** More pairs than this are finer than any screen. */
const MOST_PAIRS = 16384;

/** What one sees of a sound in a clip, as `[min, max]` pairs over its whole length: a loop shows its round again and again. */
export function clipPeaks(source: AudioSource, clip: ArrangementClip, song: Pick<Arrangement, 'tempoBpm' | 'ppq'>): Float32Array | null {
    if (!source.peaks) return null;
    const long = lengthOfRound(clip);
    const once = hexPeaksWindow(source.peaks, source.frames, clip.sourceStart ?? 0, long * framesPerTick(source, song));
    if (!clip.round) return once;
    const pairs = once.length / 2;
    const count = Math.max(1, Math.min(MOST_PAIRS, Math.round(pairs * clip.lengthTick / long)));
    const out = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
        const at = wrap((clip.into ?? 0) + ((i + 0.5) / count) * clip.lengthTick, long);
        const pair = Math.min(pairs - 1, Math.floor((at / long) * pairs));
        out[i * 2] = once[pair * 2]!;
        out[i * 2 + 1] = once[pair * 2 + 1]!;
    }
    return out;
}

/** From where to where in the song the clips of `track` reach. */
export function reach(track: ArrangementTrack): { start: number; end: number } {
    return {
        start: Math.min(...track.clips.map((clip) => clip.startTick)),
        end: Math.max(...track.clips.map((clip) => clip.startTick + clip.lengthTick)),
    };
}

/** What the clips of `track` sound like from its first to its last, one `[min, max]` pair for each of `columns`. */
export function trackPeaks({ sources, tempoBpm, ppq }: Pick<Arrangement, 'sources' | 'tempoBpm' | 'ppq'>, track: ArrangementTrack, columns: number): Float32Array {
    const { start, end } = reach(track);
    const out = new Float32Array(columns * 2);
    for (const clip of track.clips) {
        const source = sources?.[clip.sourceId];
        if (clip.mute || source?.kind !== 'audio' || !source.peaks) continue;
        const wave = clipPeaks(source, clip, { tempoBpm, ppq })!;
        const parts = wave.length / 2;
        const from = ((clip.startTick - start) / (end - start)) * columns;
        const width = (clip.lengthTick / (end - start)) * columns;
        for (let x = Math.floor(from); x < Math.min(columns, from + width); x++) {
            const part = Math.min(parts - 1, Math.max(0, Math.floor(((x - from) / width) * parts)));
            const most = Math.max(out[x * 2 + 1]!, wave[part * 2 + 1]! * (clip.gain ?? 1) * swellAt(clip.envelope, ((x - from) / width) * clip.lengthTick));
            out[x * 2] = -most;
            out[x * 2 + 1] = most;
        }
    }
    return out;
}
