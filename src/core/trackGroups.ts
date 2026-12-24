/**
 * A group of tracks in the patch: their sounds, each through its own mix, go
 * together into the `sound` of the group's track node, and from its `audio`
 * through the group's mix to where they went before. The song says which track
 * is in which group (`into`, see `src/song/groups.ts`); this leads the sound
 * there. An effect on the group stands on its `audio`, before its mix.
 */

import { ledIntoGroup, levelsOf } from './backstage';
import { mixLines } from './coreMixer';
import { jointsOf, ownMixLines, patchAfter, tidyLines, wireLines } from './joins';
import type { CoreModel } from './projection';
import { splitRef, type CoreDoc } from './protocol';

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

/** Where the sound of the track node `node` goes after its mix. */
export function goesTo(patch: CoreDoc, node: string): string[] {
    const ends = levelsOf(patch, node).flatMap((level) => reads(patch, `${level}.audio`));
    return [...new Set([...ends.map((to) => socketOf(patch, to)), ...ownOuts(patch, node).map((out) => `${out}.audio`)])];
}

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
    /** Where a group that leads nowhere yet goes: where the first of its tracks went. */
    const leads = new Map<string, string | undefined>();
    for (const { node, into } of moves) {
        const there = goesTo(patch, node);
        if (into !== undefined ? there.every((socket) => socket === `${into}.sound`) && there.length : !there.some((socket) => ledIntoGroup(patch, socket))) continue;
        const home = there.find((socket) => !(into !== undefined && socket === `${into}.sound`));
        const target = into !== undefined ? `${into}.sound` : goesTo(patch, splitRef(home!)[0])[0];
        if (into !== undefined && !leads.has(into)) leads.set(into, home);
        const outs = ownOuts(patch, node);
        for (const out of outs) if (patch.wires.has(`${out}.audio`)) say(ownMixLines(patch, `${out}.audio`, name));
        for (const level of levelsOf(patch, node)) {
            const from = `${level}.audio`;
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
        if (patch.nodes.get(group)?.kind !== 'timeline.track' || reads(patch, `${group}.audio`).length || home === undefined) continue;
        const mix = mixLines(patch, group, `${group}.audio`, new Set());
        say(mix.lines);
        say(wireLines(patch, model.kinds, mix.after, home, name));
    }
    return lines;
}
