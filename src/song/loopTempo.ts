/** Sounds that keep to a beat: how fast a loop goes, a sound told to follow the song's tempo, and one played to it. */

import type { Arrangement, AudioSource } from './types';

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

/** The tempo the song goes at all the way between two places; 0 where it changes on the way. */
function steadyTempo({ tempoBpm, tempos }: Pick<Arrangement, 'tempoBpm' | 'tempos'>, from: number, to: number): number {
    if (!tempos) return tempoBpm;
    const here = tempos.filter(({ tick }) => tick <= from).at(-1);
    const turns = tempos.some(({ tick }) => tick > from && tick < to);
    return here && !here.glide && !turns ? here.bpm : 0;
}

/**
 * The tempo a take was played to between two places of the song: with it the
 * take goes along when the song gets another. 0 where nothing kept time for
 * who played, neither a `beat` (the click, a sequencer) nor another clip: what
 * is played freely stays as it is, and the song's tempo can be set to it.
 */
export function playedTo(song: Pick<Arrangement, 'tempoBpm' | 'tempos' | 'tracks'>, from: number, to: number, beat: boolean, take?: string): number {
    const heard = beat || song.tracks.some((track) => !track.mute && track.clips.some((clip) => clip.id !== take && !clip.mute && clip.startTick < to && clip.startTick + clip.lengthTick > from));
    return heard ? steadyTempo(song, from, to) : 0;
}

/** Frames of a sound that go by in a tick of a song at `tempoBpm`, or at its own tempo where it follows the song's. */
export function framesPerTick(source: AudioSource, { tempoBpm, ppq = 960 }: { tempoBpm: number; ppq?: number }): number {
    return ((60 / (source.naturalBpm || tempoBpm)) * source.sampleRate) / ppq;
}
