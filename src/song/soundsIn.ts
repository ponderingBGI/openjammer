/** Where in a recording something sounds: the lines somebody sang, for whoever cannot see the wave. */

import { clipPeaks } from './trackPeaks';
import type { Arrangement, ArrangementClip, AudioSource } from './types';

/** Quieter than this part of the loudest is a rest. */
const REST = 0.08;
/** So many times as loud as the room is more than the room, as long as that is no more than half of the loudest. */
const OVER_ROOM = 3;
/** A rest shorter than this is a breath, in quarter notes. */
const BREATH = 0.75;
/** Under this nothing was recorded. */
const NOTHING = 0.004;

/** The stretches of `clip` in which something sounds, in ticks of the song; null when nobody knows what it looks like. */
export function soundsIn(source: AudioSource, clip: ArrangementClip, song: Pick<Arrangement, 'tempoBpm' | 'tempos' | 'ppq'>, ppq: number): { from: number; to: number }[] | null {
    const peaks = clipPeaks(source, clip, song);
    if (!peaks?.length) return null;
    const levels = Array.from({ length: peaks.length / 2 }, (_, i) => Math.max(-peaks[i * 2]!, peaks[i * 2 + 1]!));
    const loudest = Math.max(...levels);
    if (loudest < NOTHING) return [];
    // As quiet as it ever is for a while: the room, or the hiss of a line.
    const room = [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 10)]!;
    const least = Math.max(REST * loudest, Math.min(OVER_ROOM * room, loudest / 2));
    const ticks = clip.lengthTick / levels.length;
    const found: { from: number; to: number }[] = [];
    levels.forEach((level, i) => {
        if (level < least) return;
        const [from, to] = [clip.startTick + i * ticks, clip.startTick + (i + 1) * ticks];
        const last = found.at(-1);
        if (last && from - last.to < BREATH * ppq) last.to = to;
        else found.push({ from, to });
    });
    return found;
}
