/** Sounds that keep to a beat: how fast a loop goes, and a sound told to follow the song's tempo. */

import type { AudioSource } from './types';

/** Longer than this, in seconds, a sound is a song, and keeps its own speed. */
export const LONGEST_LOOP = 60;

/** The tempo a file says it has in its name: `funk 96bpm.wav`, `96_bpm`. */
const NAMED = /(?:^|[^\d.])(\d{2,3}(?:\.\d+)?)[ _-]?bpm/i;

/**
 * The beats a minute of a sound that is a loop: whole beats of four, one or
 * more, at the tempo its name says or that was `found` in it. 0 for any
 * other: a single hit, a phrase that ends where it likes, a song.
 */
export function loopBpm(source: Pick<AudioSource, 'name' | 'frames' | 'sampleRate' | 'blob'>, found: number): number {
    const seconds = source.frames / Math.max(1, source.sampleRate);
    if (seconds > LONGEST_LOOP) return 0;
    const said = Number((NAMED.exec(source.name) ?? NAMED.exec(source.blob ?? ''))?.[1] ?? 0);
    for (const bpm of [said, found]) {
        if (!(bpm >= 40 && bpm <= 250)) continue;
        const beats = (seconds * bpm) / 60;
        const whole = Math.round(beats / 4) * 4;
        if (!whole) continue;
        // As long as its beats to the ear: the file's length says its tempo best.
        if (Math.abs(beats - whole) < 0.02) return Math.round((whole * 60e4) / seconds) / 1e4;
        // An MP3 is padded, and a hit may ring on a little past the last beat.
        if (beats > whole && beats - whole < 0.15) return bpm;
    }
    return 0;
}

/** Frames of a sound that go by in a tick of a song at `tempoBpm`, or at its own tempo where it follows the song's. */
export function framesPerTick(source: AudioSource, { tempoBpm, ppq = 960 }: { tempoBpm: number; ppq?: number }): number {
    return ((60 / (source.naturalBpm || tempoBpm)) * source.sampleRate) / ppq;
}
