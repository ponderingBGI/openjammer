/**
 * An effect added on clips: it goes on their track as any effect does
 * (`playsAtOnce.ts`), switched off, and the clips name it, so that the engine
 * has it on while one of them is heard.
 */

import { newPlaces, type EditPlace } from '../ai/ask/patchText';
import { clipsThrough, effectsNamed, rootOf, standIn } from '../song/through';
import type { Arrangement, ArrangementClip } from '../song/types';
import { TRACK_KIND } from './backstage';
import { songId } from './coreSongNotes';
import { patchAfter } from './joins';
import { closedLines, SWITCH } from './passes';
import { copyBehind, playsAtOnce } from './playsAtOnce';
import { deleteLines, givenName, type CoreModel } from './projection';
import { parseOp, quoteText } from './protocol';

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

/** What a change of the song asks of the effects that clips alone go through. */
export interface EffectsAlong {
    /** Those a clip names now that the patch may lack, by the one each is set like, and the track they are for. */
    come: { id: string; like?: string; track: string }[];
    /** Those no clip is left on. */
    go: string[];
}

/**
 * The effects that go along with the clips which went to another track, were
 * pasted there, or came back. One goes when the clips on it went to another
 * track, and one made for them here also when they are gone.
 */
export function effectsAlong(before: Arrangement, now: Arrangement): EffectsAlong {
    const were = effectsNamed(before);
    const are = effectsNamed(now);
    const placed = (song: Arrangement) => song.tracks.flatMap((track) => track.clips.map((clip) => ({ clip, track: track.id ?? track.ref })));
    const old = new Map(placed(before).map((found) => [found.clip.id, found]));
    const there = new Map(placed(now).map((found) => [found.clip.id, found.track]));
    const come = new Map<string, EffectsAlong['come'][number]>();
    for (const { clip, track } of placed(now)) clip.through?.forEach((id, at) => {
        if (were.has(id) || come.has(id)) return;
        const like = old.get(clip.id)?.clip.through?.[at];
        come.set(id, { id, track, ...(like !== undefined && { like }) });
    });
    const go = [...were].filter((id) => !are.has(id) && [...old.values()].some(({ clip, track }) => {
        const on = clip.through?.includes(id) ? there.get(clip.id) : undefined;
        return clip.through?.includes(id) && (on !== undefined ? on !== track : id === standIn(id, track));
    }));
    return { come: [...come.values()], go };
}

/**
 * The lines that put the effects of {@link effectsAlong} in the patch, their
 * cards where there is room, and take those away that are left; one that all of
 * its track goes through stays. `kept` has what brings back one that went.
 */
export function alongLines(model: CoreModel, { come, go }: EffectsAlong, kept: (id: string) => readonly string[] | undefined, place: EditPlace): string[] {
    const lines: string[] = [];
    let patch = model.patch;
    const more = (added: readonly string[]) => {
        lines.push(...added);
        patch = patchAfter(patch, added);
    };
    for (const { id } of come) {
        const back = patch.nodes.has(id) ? undefined : kept(id);
        if (!back) continue;
        more(back);
    }
    const base = { ...model, patch };
    const made: string[] = [];
    const names: string[] = [];
    for (const { id, like, track } of come) {
        if (patch.nodes.has(id)) continue;
        const node = songId(track);
        // Pasted, it is set like the one it was made after, or another made after that.
        const alike = [...patch.nodes].filter(([other, { sets }]) => rootOf(other) === rootOf(id) && sets.get(SWITCH) === '0').map(([other]) => other);
        const from = like !== undefined && patch.nodes.has(like) ? like : alike.find((other) => other === rootOf(id)) ?? alike[0];
        if (from === undefined || patch.nodes.get(node)?.kind !== TRACK_KIND) continue;
        const added = copyBehind({ ...model, patch }, new Set(), from, { beside: node, id });
        if (!added) continue;
        // What the track went into is let go first: the engine never takes a second cable there.
        more(added.flatMap((line) => {
            const op = parseOp(line);
            return op?.op === 'wire' && patch.wires.has(op.to) ? [`unwire ${op.to}`, line] : [line];
        }));
        made.push(id);
        const name = givenName(model.layout, from);
        if (name) names.push(`layout set ${id}.text ${quoteText(name)}`);
    }
    if (made.length) lines.push(...newPlaces(base, patch, made, place), ...names);
    const left = go.filter((id) => patch.nodes.get(id)?.sets.get(SWITCH) === '0');
    if (left.length) {
        const now = { ...model, patch };
        more([...closedLines(now, new Set(left)), ...deleteLines(now, left)]);
    }
    return lines;
}
