/**
 * An effect that several tracks share: one reverb for the whole band. It
 * stands on a track of its own, whose lane is its face, and every other track
 * lets a part of its sound go there, taken behind its level, so that a track
 * that gets softer or is muted does so in the reverb too.
 *
 * In the patch that part goes through an `audio.send` into the `sound` of the
 * shared track's node. The canvas shows it as the cable it is, from the
 * instrument to the effect (`joins.ts`). Its `amount` is an input like any
 * other: a line in the song, a knob or a slow wave can turn it.
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { levelsOf } from './backstage';
import { soundReaches, stripLines } from './coreMixer';
import { jointsOf, ownMixLines, patchAfter, SEND_KIND, socketOf, tidyLines, wireLines } from './joins';
import type { CoreModel } from './projection';
import { formatNumber, splitRef, type CoreDoc } from './protocol';
import { settledOps } from './settledOps';
import { ownOuts } from './trackGroups';

type Wired = Pick<CoreModel, 'patch' | 'kinds'>;
type Free = (base: string, patch: CoreDoc) => string;

/** What lets a part of a track's sound go to a shared effect. */
export interface Send {
    node: string;
    /** From 0, nothing, to 1, all of it. */
    amount: number;
    /** What turns it instead of a hand. */
    by?: string;
}

/** What goes to each shared track, by its node: the tracks that send there, by theirs, one send for each sound they make. */
export function sendsOf(patch: CoreDoc): Map<string, Map<string, Send[]>> {
    const all = new Map<string, Map<string, Send[]>>();
    const sends = [...patch.nodes].filter(([, { kind }]) => kind === SEND_KIND);
    if (!sends.length) return all;
    const joints = jointsOf(patch);
    for (const [node, { sets }] of sends) {
        const [leads, from] = [joints.get(node), patch.wires.get(`${node}.audio`)];
        const turned = from && patch.wires.get(`${splitRef(from)[0]}.gain`);
        if (!leads || !turned) continue;
        const [to, port] = splitRef(socketOf(patch, leads, joints));
        const [track, turns] = splitRef(turned);
        if (port !== 'sound' || turns !== 'level') continue;
        const by = patch.wires.get(`${node}.amount`);
        const into = all.get(to) ?? new Map<string, Send[]>();
        all.set(to, into.set(track, [...(into.get(track) ?? []), { node, amount: Number(sets.get('amount') ?? 0), ...(by ? { by } : {}) }]));
    }
    return all;
}

/** Whether a part of the sound of `track` can go to the shared track `to`: not where that would come round to itself. */
export const canSend = (patch: CoreDoc, track: string, to: string): boolean => track !== to && patch.nodes.has(to) && patch.nodes.has(track) && !soundReaches(patch, to, new Set([track]));

/**
 * The lines that let `amount` of the sound of the track node `track` go to the
 * shared track `to`. None of it takes the cable away, unless it `stays`: a
 * hand that pulls it down may come up again.
 */
export function sendLines({ patch: was, kinds }: Wired, track: string, to: string, amount: number, free: Free, stays = false): string[] {
    const there = sendsOf(was).get(to)?.get(track);
    if (there && (amount > 0 || stays)) return there.flatMap(({ node, by }) => (by ? [] : [`set ${node}.amount ${formatNumber(amount)}`]));
    if (there) {
        const gone = there.map(({ node }) => `del ${node}`);
        return [...gone, ...tidyLines(was, gone)];
    }
    if (amount <= 0 || !canSend(was, track, to)) return [];
    const lines: string[] = [];
    let patch = was;
    const say = (more: readonly string[]) => {
        lines.push(...more);
        patch = patchAfter(patch, more);
    };
    const name = (base: string) => free(base, patch);
    // It is taken behind the track's own level, which may still be the speaker's.
    if (!levelsOf(patch, track).length && !ownOuts(patch, track).length) say(stripLines(patch, track, new Set(), kinds).lines);
    for (const out of ownOuts(patch, track)) if (patch.wires.has(`${out}.audio`)) say(ownMixLines(patch, `${out}.audio`, name));
    for (const level of levelsOf(patch, track)) {
        const send = name(`${track}-send`);
        say([`node ${send} ${SEND_KIND} amount=${formatNumber(amount)}`, `wire ${level}.audio -> ${send}.audio`]);
        say(wireLines(patch, kinds, `${send}.audio`, `${to}.sound`, name, () => true));
    }
    return lines;
}

/** The lines that take away every send of the track node `id`, those to it and those from it. */
export function withoutSends(patch: CoreDoc, id: string): string[] {
    const gone = [...sendsOf(patch)].flatMap(([to, from]) => [...from].flatMap(([track, sends]) => (to === id || track === id ? sends.map(({ node }) => `del ${node}`) : [])));
    return gone.length ? [...gone, ...tidyLines(patch, gone)] : [];
}

/** {@link sendsOf} the patch that plays, for the heads of the lanes. */
export const useSends = create<ReadonlyMap<string, ReadonlyMap<string, readonly Send[]>>>(() => new Map());

/** Keep {@link useSends} as the patch of `session` is. Returns the function that stops it. */
export function attachSends(session: CoreSession): () => void {
    const read = () => {
        const now = sendsOf(session.patch);
        if (now.size || useSends.getState().size) useSends.setState(now, true);
    };
    const ops = settledOps(session, read);
    const offs = [
        session.on('op', (op, _line, echoOfEdit) => {
            const turned = (op.op === 'set' || op.op === 'unset') && useSends.getState().size > 0 && session.patch.nodes.get(splitRef(op.ref)[0])?.kind === SEND_KIND;
            if (turned || op.op === 'node' || op.op === 'del' || op.op === 'kind' || op.op === 'wire' || op.op === 'unwire') ops.op(echoOfEdit);
        }),
        ops.stop,
        session.on('loaded', read),
    ];
    read();
    return () => {
        for (const off of offs) off();
        useSends.setState(new Map(), true);
    };
}
