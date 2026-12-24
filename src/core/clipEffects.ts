/**
 * An effect added on clips: it goes on their track as any effect does
 * (`playsAtOnce.ts`), switched off, and the clips name it, so that the engine
 * has it on while one of them is heard.
 */

import { clipsThrough, effectsNamed } from '../song/through';
import type { Arrangement, ArrangementClip } from '../song/types';
import { TRACK_KIND } from './backstage';
import { songId } from './coreSongNotes';
import { patchAfter } from './joins';
import { SWITCH } from './passes';
import { playsAtOnce } from './playsAtOnce';
import type { CoreModel } from './projection';
import { quoteText } from './protocol';

export interface OnClips {
    /** The lines that add it, once for each track. */
    lines: string[];
    /** The ops of the song by which the clips go through it. */
    song: string[];
}

/** The names of effects a new one may not have. */
export const namesTaken = (arrangement: Arrangement | null, claimed: ReadonlySet<string>): Set<string> => new Set([...claimed, ...effectsNamed(arrangement)]);

/** `kind` on the clips `ids`, each track's with one of its own; `behind`: right behind that effect of theirs. Null where it cannot be put on their track. */
export function effectOnClips(
    model: CoreModel, claimed: ReadonlySet<string>, kind: string, sets: ReadonlyMap<string, number | string> | undefined,
    arrangement: Arrangement, ids: readonly string[], behind?: string,
): OnClips | null {
    const taken = namesTaken(arrangement, claimed);
    const lines: string[] = [];
    const song: string[] = [];
    let patch = model.patch;
    for (const track of arrangement.tracks) {
        const clips = track.clips.filter((clip) => clip.id !== undefined && ids.includes(clip.id));
        if (!clips.length) continue;
        const node = songId(track.id ?? track.ref);
        if (patch.nodes.get(node)?.kind !== TRACK_KIND) return null;
        const added = playsAtOnce({ ...model, patch }, taken, kind, new Map([...sets ?? [], [SWITCH, 0]]), behind ?? node);
        if (!added) return null;
        const id = added[0]!.split(' ')[1]!;
        taken.add(id);
        patch = patchAfter(patch, added);
        lines.push(...added);
        song.push(...clips.map((clip) => goesThrough(clip, [...clip.through ?? [], id])));
    }
    return lines.length ? { lines, song } : null;
}

const goesThrough = (clip: ArrangementClip, effects: readonly string[]): string => `song set ${songId(clip.id!)}.through ${quoteText(effects.join(' '))}`;

/** The clips a new effect belongs to when `node`, which it goes behind, is an effect of clips alone. */
export function sameClipsAs(model: CoreModel, arrangement: Arrangement | null, node: string | undefined): string[] {
    const off = node !== undefined && model.patch.nodes.get(node)?.sets.get(SWITCH) === '0';
    return off ? clipsThrough(arrangement, node).map((clip) => clip.id!) : [];
}
