/**
 * A track without its layers, for programs that have none: of clips that lie
 * over one another only what is heard is left, each piece a clip of its own.
 * A muted clip hides nothing and stays as it is.
 */

import { swellAt } from '../envelope';
import { heardOf, partOf, roundsOf } from '../rounds';
import { stripAt, type Strip } from '../strips';
import type { Arrangement, ArrangementClip, ArrangementTrack, AutomationPoint } from '../types';

const endOf = (clip: ArrangementClip): number => clip.startTick + clip.lengthTick;

/** What of a clip no clip of a higher layer lies over. */
function openIn(track: ArrangementTrack, clip: ArrangementClip): Array<[from: number, to: number]> {
    const over = track.clips
        .filter((other) => !other.mute && (other.layerIndex ?? 0) > (clip.layerIndex ?? 0) && other.startTick < endOf(clip) && clip.startTick < endOf(other))
        .sort((a, b) => a.startTick - b.startTick);
    const open: Array<[number, number]> = [];
    let from = clip.startTick;
    for (const other of over) {
        if (other.startTick > from) open.push([from, other.startTick]);
        from = Math.max(from, endOf(other));
    }
    if (from < endOf(clip)) open.push([from, endOf(clip)]);
    return open;
}

/** The clips of a track as they are heard, from the first to the last. A fade stays with the edge it is on. */
export function clipsAsHeard(song: Arrangement, track: ArrangementTrack): ArrangementClip[] {
    return track.clips.flatMap((clip): ArrangementClip[] => {
        if (clip.lengthTick <= 0) return [];
        const open: Array<[number, number]> = clip.mute ? [[clip.startTick, endOf(clip)]] : openIn(track, clip);
        return open.map(([from, to]) => (from === clip.startTick && to === endOf(clip) ? clip : partOf(song, clip, from, to)));
    }).sort((a, b) => a.startTick - b.startTick);
}

/** A note where it is heard in the song. */
export interface HeardNote {
    tick: number;
    endTick: number;
    pitch: number;
    /** 1 to 127, with the gain its clip has where it begins. */
    vel: number;
}

/** How hard a note is with the gain of its clip: what stands for that gain where only notes go. */
export const velocityWith = (vel: number | undefined, gain: number | undefined): number => Math.max(1, Math.min(127, Math.round((vel ?? 100) * (gain ?? 1))));

/** Every note of a track as it is heard: loops played out, and none that begins under a higher layer. */
export function notesAsHeard(song: Arrangement, track: ArrangementTrack): HeardNote[] {
    return track.clips.flatMap((clip): HeardNote[] => {
        const source = song.sources?.[clip.sourceId];
        if (clip.mute || clip.gain === 0 || source?.kind !== 'midi') return [];
        const open = openIn(track, clip);
        return source.notes.flatMap((note) => heardOf(note, clip).flatMap(({ tick, endTick }): HeardNote[] => {
            const within = open.find(([from, to]) => from <= tick && tick < to);
            return within ? [{ tick, endTick: Math.min(endTick, within[1]), pitch: note.pitch, vel: velocityWith(note.vel, (clip.gain ?? 1) * swellAt(clip.envelope, tick - clip.startTick)) }] : [];
        }));
    }).sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}

/** Where a strip is as the notes of a track play, said again every `step` ticks while it moves, and let go where a clip ends. */
export function stripAsHeard(song: Arrangement, track: ArrangementTrack, strip: Strip, step: number): AutomationPoint[] {
    const said: AutomationPoint[] = [];
    const say = (tick: number, value: number) => { if (value !== (said.at(-1)?.value ?? 0)) said.push({ tick, value }); };
    for (const clip of clipsAsHeard(song, track)) {
        const source = song.sources?.[clip.sourceId];
        const line = !clip.mute && clip.gain !== 0 && source?.kind === 'midi' ? source[strip] : undefined;
        if (!line?.length) continue;
        for (const { origin, from, to } of roundsOf(clip)) {
            for (let tick = from; tick < to; tick += step) say(tick, stripAt(line, tick - origin + (clip.sourceStart ?? 0)));
        }
        say(endOf(clip), 0);
    }
    return said;
}
