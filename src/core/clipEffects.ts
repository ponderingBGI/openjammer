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
import { closedLines, effectOf, kindOf, SWITCH } from './passes';
import { copyBehind, playsAtOnce } from './playsAtOnce';
import { deleteLines, givenName, type CoreModel } from './projection';
import { cloneDoc, parseOp, quoteText, splitRef } from './protocol';

export interface OnClips {
    /** The lines that add it, once for each track. */
    lines: string[];
    /** The ops of the song by which the clips go through it. */
    song: string[];
}

/** The names a new effect may not have: those that clips name, and those that theirs were made after, by which they are known on every track. */
export function namesTaken(arrangement: Arrangement | null, claimed: ReadonlySet<string>): Set<string> {
    const named = [...effectsNamed(arrangement)];
    return new Set([...claimed, ...named, ...named.map(rootOf)]);
}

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
    /** Those a clip names now that the patch may lack, the clip, the one it went through before or was copied with, and the track they are for. */
    come: { id: string; clip?: string; like?: string; track: string }[];
    /** Those no clip is left on, with the clips that were. */
    go: { id: string; clips: string[] }[];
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
        const like = (old.get(clip.id)?.clip.through ?? clip.copiedThrough)?.[at];
        come.set(id, { id, track, ...(clip.id !== undefined && { clip: clip.id }), ...(like !== undefined && { like }) });
    });
    const go = [...were].filter((id) => !are.has(id)).flatMap((id) => {
        const on = [...old.values()].filter(({ clip }) => clip.through?.includes(id));
        const left = on.some(({ clip, track }) => (there.has(clip.id) ? there.get(clip.id) !== track : id === standIn(id, track)));
        return left ? [{ id, clips: on.flatMap(({ clip }) => clip.id ?? []) }] : [];
    });
    return { come: [...come.values()], go };
}

/** How many steps, and how many effects that went, are kept to come back. */
const KEPT = 64;

const keepFew = (kept: { size: number; keys(): Iterator<string>; delete(id: string): unknown }) => {
    while (kept.size > KEPT) kept.delete(kept.keys().next().value!);
};

/** How many effects the sound went through before `node`. */
function depthOf(model: CoreModel, node: string): number {
    const seen = new Set<string>();
    for (let at: string | undefined = node; at !== undefined && !seen.has(at);) {
        const passes = effectOf(kindOf(model, at));
        if (!passes) break;
        seen.add(at);
        const from = model.patch.wires.get(`${at}.${passes.in.name}`);
        at = from && splitRef(from)[0];
    }
    return seen.size;
}

/**
 * Has the patch follow the clips with effects of their own. It knows those that
 * went: an undo brings one back as it was, and a clip that was cut takes a copy
 * of its own to where it is pasted.
 */
export class EffectsFollow {
    /** The patch as it was when an effect went, by its name, and the clips that were on it. */
    private readonly gone = new Map<string, { was: CoreModel; clips: readonly string[] }>();
    /** What undoes a step, and the wires it left. */
    private steps: { come: string; go: string; back: readonly string[]; wires: ReadonlyMap<string, string> }[] = [];

    /** The lines that put what comes in the patch, its card where there is room, and take away what is left; one that all of its track goes through stays. */
    lines(model: CoreModel, { come, go }: EffectsAlong, place: EditPlace): string[] {
        if (go.length) {
            const was = { ...model, patch: cloneDoc(model.patch), layout: cloneDoc(model.layout) };
            for (const { id, clips } of go) {
                if (!was.patch.nodes.has(id)) continue;
                this.gone.delete(id);
                this.gone.set(id, { was, clips });
            }
            keepFew(this.gone);
        }
        const back = this.steps.map((step) => step.come === idsOf(go) && step.go === idsOf(come) && sameWires(step, model.patch.wires)).lastIndexOf(true);
        if (back >= 0) return [...this.steps.splice(back, 1)[0]!.back];

        const lines: string[] = [];
        let patch = model.patch;
        const more = (added: readonly string[]) => {
            lines.push(...added);
            patch = patchAfter(patch, added);
        };
        const made: string[] = [];
        const names: string[] = [];
        /** Those that found no place on their track: what they are like stays. */
        const failed = new Set<string>();
        const wanted = come.filter(({ id }) => !patch.nodes.has(id)).flatMap((one) => {
            const like = this.likeOf(model, one);
            return like ? [{ ...one, ...like }] : [];
        });
        // Each goes in right behind the mix of its track, so the last on the sound goes first.
        wanted.sort((a, b) => depthOf(b.was, b.from) - depthOf(a.was, a.from));
        for (const { id, track, from, was } of wanted) {
            const node = songId(track);
            const added = patch.nodes.get(node)?.kind === TRACK_KIND ? copyBehind({ ...model, patch }, new Set(), from, { beside: node, id }, was) : null;
            if (!added) {
                failed.add(rootOf(id));
                continue;
            }
            // What the track went into is let go first: the engine never takes a second cable there.
            more(added.flatMap((line) => {
                const op = parseOp(line);
                return op?.op === 'wire' && patch.wires.has(op.to) ? [`unwire ${op.to}`, line] : [line];
            }));
            made.push(id);
            const name = givenName(was.layout, from);
            if (name) names.push(`layout set ${id}.text ${quoteText(name)}`);
        }
        const left = go.flatMap(({ id }) => (patch.nodes.get(id)?.sets.get(SWITCH) === '0' && !failed.has(rootOf(id)) ? [id] : []));
        if (left.length) {
            const now = { ...model, patch };
            more([...closedLines(now, new Set(left)), ...deleteLines(now, left)]);
        }
        if (made.length) lines.push(...newPlaces(model, patch, made, place), ...names);
        return lines;
    }

    /** The lines were done: `back` undoes them, and the patch is now wired like this. */
    done({ come, go }: EffectsAlong, back: readonly string[], wires: ReadonlyMap<string, string>): void {
        this.steps = [...this.steps, { come: idsOf(come), go: idsOf(go), back, wires: new Map(wires) }].slice(-KEPT);
    }

    /** The effect a new one is set like, and the patch that has it: itself, for a clip that comes back to it, else the one the clip had, else any made after the same. */
    private likeOf(model: CoreModel, { id, clip, like }: EffectsAlong['come'][number]): { from: string; was: CoreModel } | undefined {
        const itself = this.gone.get(id);
        if (itself && clip !== undefined && itself.clips.includes(clip)) return { from: id, was: itself.was };
        const { nodes } = model.patch;
        if (like !== undefined && nodes.has(like)) return { from: like, was: model };
        const before = like === undefined ? undefined : this.gone.get(like);
        if (before) return { from: like!, was: before.was };
        const alike = (other: string) => rootOf(other) === rootOf(id);
        const here = [...nodes].filter(([other, { sets }]) => alike(other) && sets.get(SWITCH) === '0').map(([other]) => other);
        const from = here.find((other) => other === rootOf(id)) ?? here[0];
        if (from !== undefined) return { from, was: model };
        const last = [...this.gone.keys()].filter(alike).at(-1);
        return last === undefined ? undefined : { from: last, was: this.gone.get(last)!.was };
    }
}

const idsOf = (effects: readonly { id: string }[]): string => effects.map(({ id }) => id).sort().join(' ');

/** Whether all that the lines `back` name is wired as it was. What the keyboard plays by now, say, is nothing to them. */
function sameWires({ back, wires }: { back: readonly string[]; wires: ReadonlyMap<string, string> }, now: ReadonlyMap<string, string>): boolean {
    const named = new Set(back.flatMap((line) => {
        // Those of the canvas are not of the patch.
        const op = line.startsWith('layout ') ? null : parseOp(line);
        return op?.op === 'wire' ? [op.from, op.to].map((end) => splitRef(end)[0]) : op?.op === 'unwire' ? [splitRef(op.to)[0]] : [];
    }));
    const theirs = (all: ReadonlyMap<string, string>) => [...all].filter((wire) => wire.some((end) => named.has(splitRef(end)[0])));
    const were = theirs(wires);
    return were.length === theirs(now).length && were.every(([to, from]) => now.get(to) === from);
}
