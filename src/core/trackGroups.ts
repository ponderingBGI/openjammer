/**
 * A group of tracks in the patch: their sounds, each through its own mix and
 * the effects that are its alone, go together into the `sound` of the group's track node, and from its `audio`
 * through the group's mix to where they went before. The song says which track
 * is in which group (`into`, see `src/song/groups.ts`); this leads the sound
 * there. An effect on the group stands on its `audio`, before its mix.
 */

import { ledIntoGroup, levelsOf, TRACK_KIND } from './backstage';
import { mixLines } from './coreMixer';
import { jointsOf, ownMixLines, patchAfter, tidyLines, wireLines } from './joins';
import { MASTER } from './master';
import { effectOf, kindOf } from './passes';
import type { CoreModel } from './projection';
import { splitRef, type CoreDoc } from './protocol';

type Wired = Pick<CoreModel, 'patch' | 'kinds'>;

/** The input a sound gets to, past what adds it to others. */
function socketOf(patch: CoreDoc, to: string): string {
    const joints = jointsOf(patch);
    let socket = to;
    for (const seen = new Set<string>(); ;) {
        const [node] = splitRef(socket);
        const next = joints.get(node);
        if (next === undefined || seen.has(node)) return socket;
        seen.add(node);
        socket = next;
    }
}

/** The inputs the output `from` is wired to. */
const reads = (patch: CoreDoc, from: string): string[] => [...patch.wires].flatMap(([to, by]) => (by === from ? [to] : []));

/** The output a track alone plays into, whose own level and mute are the track's. */
const ownOuts = (patch: CoreDoc, node: string): string[] => reads(patch, `${node}.gain`).map((to) => splitRef(to)).flatMap(([out, port]) => (port === 'volume' && patch.nodes.get(out)?.kind === 'audio.out' ? [out] : []));

/**
 * Where the sound of the track node `node` is whole: behind its mix, and
 * behind any effect that it alone goes through from there, as in a patch whose
 * levels stand before the effects. What several sounds go through is not its.
 */
function wholeAt({ patch, kinds }: Wired, node: string): string[] {
    return levelsOf(patch, node).map((level) => {
        let at = `${level}.audio`;
        for (const seen = new Set<string>(); ;) {
            const [to, ...more] = reads(patch, at);
            if (to === undefined || more.length) return at;
            const [effect, port] = splitRef(to);
            if (seen.has(effect) || patch.nodes.get(effect)?.kind === MASTER || patch.nodes.get(effect)?.kind === TRACK_KIND) return at;
            seen.add(effect);
            const passes = effectOf(kindOf({ patch, kinds }, effect));
            const out = passes?.in.name === port ? `${effect}.${passes.out.name}` : undefined;
            if (out === undefined || !reads(patch, out).length) return at;
            at = out;
        }
    });
}

/** Where the sound of the track node `node` goes from these outputs. */
const goesFrom = (patch: CoreDoc, node: string, outputs: readonly string[]): string[] =>
    [...new Set([...outputs.flatMap((from) => reads(patch, from)).map((to) => socketOf(patch, to)), ...ownOuts(patch, node).map((out) => `${out}.audio`)])];

/** Where the sound of the track node `node` goes once it is whole. */
export const goesTo = (model: Wired, node: string): string[] => goesFrom(model.patch, node, wholeAt(model, node));

/**
 * The lines that lead the sound of each track node to where the song says it
 * is: `into` the group's node, or with none to where the group's own goes.
 * What is there already is left as it is, so that after an undo of the patch's
 * own nothing is asked for. `free` gives a node its id.
 */
export function groupLines(model: Pick<CoreModel, 'patch' | 'layout' | 'kinds'>, moves: ReadonlyArray<{ node: string; into?: string }>, free: (base: string, patch: CoreDoc) => string): string[] {
    const lines: string[] = [];
    let patch = model.patch;
    const say = (more: readonly string[]) => {
        lines.push(...more);
        patch = patchAfter(patch, more);
    };
    const name = (base: string) => free(base, patch);
    // What is a track's alone is asked of the patch as it was: one after the other they leave an effect they share.
    const ends = new Map(moves.map(({ node }) => [node, wholeAt(model, node)]));
    /** Where a group that leads nowhere yet goes: where the first of its tracks went. */
    const leads = new Map<string, string | undefined>();
    for (const { node, into } of moves) {
        const there = goesFrom(patch, node, ends.get(node)!);
        if (into !== undefined ? there.every((socket) => socket === `${into}.sound`) && there.length : !there.some((socket) => ledIntoGroup(patch, socket))) continue;
        const home = there.find((socket) => !(into !== undefined && socket === `${into}.sound`));
        // Out of a group a sound goes where the group's mix does, before what stands there for all in it.
        const group = splitRef(home!)[0];
        const target = into !== undefined ? `${into}.sound` : goesFrom(patch, group, levelsOf(patch, group).map((level) => `${level}.audio`))[0];
        if (into !== undefined && !leads.has(into)) leads.set(into, home);
        const outs = ownOuts(patch, node);
        for (const out of outs) if (patch.wires.has(`${out}.audio`)) say(ownMixLines(patch, `${out}.audio`, name));
        for (const from of outs.length ? levelsOf(patch, node).map((level) => `${level}.audio`) : ends.get(node)!) {
            const gone = reads(patch, from).map((to) => `unwire ${to}`);
            say([...gone, ...tidyLines(patch, gone)]);
            if (target !== undefined) say(wireLines(patch, model.kinds, from, target, name));
        }
        for (const out of outs) {
            // An output of its own that hears nothing any more goes, unless the group is about to take it.
            if (patch.wires.has(`${out}.audio`) || [...leads.values()].includes(`${out}.audio`)) continue;
            say([`del ${out}`, ...(model.layout.nodes.has(out) ? [`layout del ${out}`] : [])]);
        }
    }
    for (const [group, home] of leads) {
        if (patch.nodes.get(group)?.kind !== TRACK_KIND || reads(patch, `${group}.audio`).length || home === undefined) continue;
        const mix = mixLines(patch, group, `${group}.audio`, new Set());
        say(mix.lines);
        say(wireLines(patch, model.kinds, mix.after, home, name));
    }
    return lines;
}
