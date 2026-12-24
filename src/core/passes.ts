/**
 * What only passes a signal on: an effect, a sound in and a sound out, and
 * what does the same for notes (a chord for each key, an arpeggio, a range of
 * the keys). It goes on a cable, belongs to what the cable is of, and when it
 * is taken off the cable closes again.
 */

import { jointsOf, wiresInto } from './joins';
import type { CoreModel } from './projection';
import { splitRef, type CoreDoc, type Kind, type KindPort } from './protocol';

export const isSound = (port: KindPort) => port.flow === 'stream' && port.type === 'audio';
/** What a kind plays for headphones alone, the room hears nothing of it. */
export const EARS = 'ears';
/** The output of a kind that headphones take: the one made for them, else its sound. */
export const outForEars = (kind: Kind | undefined): string | undefined => (kind?.out.find(({ name }) => name === EARS) ?? kind?.out.find(isSound))?.name;
export const isNotes = (port: KindPort) => port.flow === 'event' && port.type === 'note';

/** The one item there is, or nothing. */
export const only = <T>(items: readonly T[]): T | undefined => (items.length === 1 ? items[0] : undefined);

/** The patch and the kinds of its nodes. */
export type Wired = Pick<CoreModel, 'patch' | 'kinds'>;

export const kindOf = ({ patch, kinds }: Wired, node: string): Kind | undefined => kinds.get(patch.nodes.get(node)?.kind ?? '');

/** The input and the output a kind passes a signal through. */
export interface Through {
    in: KindPort;
    out: KindPort;
}

function through(kind: Kind | undefined, carries: (port: KindPort) => boolean): Through | undefined {
    const out = only(kind?.out.filter(carries) ?? []);
    const ins = kind?.in.filter(carries) ?? [];
    // Of several, the one with the output's name is what goes through; the others are only listened to, as what a duck steps back for.
    const into = only(ins) ?? ins.find(({ name }) => name === out?.name);
    return into && out ? { in: into, out } : undefined;
}

/** Where a sound goes through an effect. A plugin says itself whether it is an instrument: many an effect takes notes in too. */
export const effectOf = (kind: Kind | undefined): Through | undefined => ((kind?.plugin ? kind.plugin.instrument : kind?.in.some(isNotes)) ? undefined : through(kind, isSound));

/** The input that takes an effect out of the sound and puts it back in, and silences what makes a sound of its own: its card has a button for it, and no dial. */
export const SWITCH = 'on';
export const isSwitch = (kind: Kind | undefined, port: string): boolean => kind?.switched === true && port === SWITCH;
/** Whether it makes a sound of its own, which can be silenced: an instrument, a player, a group of them. */
export const isSource = (kind: Kind | undefined): boolean => kind?.switched === true && !kind.in.some(isSound);

/** Where notes go through what changes them on the way to an instrument. */
export const noteEffectOf = (kind: Kind | undefined): Through | undefined => (kind && [...kind.in, ...kind.out].some(isSound) ? undefined : through(kind, isNotes));

/** The wires out of a node: the output, and the node and input it goes to. */
type WiresOut = (node: string) => ReadonlyArray<readonly [output: string, target: string, port: string]>;

/** The wires out of every node of a patch, read once. */
export function wiresOut(patch: CoreDoc): WiresOut {
    const out = new Map<string, Array<[string, string, string]>>();
    for (const [to, from] of patch.wires) {
        const [node, output] = splitRef(from);
        const wire: [string, string, string] = [output, ...splitRef(to)];
        const more = out.get(node);
        if (more) more.push(wire);
        else out.set(node, [wire]);
    }
    return (node) => out.get(node) ?? [];
}

/** Whether a wire that notes go through leads further: into a track, or into what only hands notes on. */
const leadsOn = (out: WiresOut, node: string, port: string) => port === 'input' || (out(node).length > 0 && out(node).every(([output]) => output === 'notes'));

/** What the notes of `node` get to: `on`, each node that only changes them on the way, and `ends`, what plays them. */
export function notesReach(out: WiresOut, node: string): { on: Set<string>; ends: Set<string> } {
    const [on, ends] = [new Set<string>(), new Set<string>()];
    const go = (from: string): void => {
        for (const [output, target, port] of out(from)) {
            if (output !== 'notes' || on.has(target)) continue;
            if (!leadsOn(out, target, port)) ends.add(target);
            else {
                on.add(target);
                go(target);
            }
        }
    };
    go(node);
    return { on, ends };
}

/** What plays the notes of `node`, a track above all. */
export const playedBy = (out: WiresOut, node: string): string[] => [...notesReach(out, node).ends];

/** What lets a part of the keys through: one hand of a split keyboard. */
export const RANGE_KIND = 'note.range';

/** The input the notes for `instrument` go into: its own, or that of the first node that changes them on the way, whether they reach it now or not. */
export function notesInto({ patch, kinds }: Pick<Wired, 'patch'> & Partial<Wired>, instrument: string): string {
    const waits = (input: string) => Boolean(noteEffectOf(kinds?.get(patch.nodes.get(splitRef(input)[0])?.kind ?? '')));
    let into = `${instrument}.notes`;
    const seen = new Set<string>();
    for (;;) {
        // An output and an input of one name: what only changes notes takes them in where it was asked for them.
        const before = patch.wires.get(into);
        if (!before?.endsWith('.notes') || seen.has(before) || !(patch.wires.has(before) || waits(before))) return into;
        seen.add(before);
        into = before;
    }
}

/**
 * The lines that close the cables which the nodes `gone` were on: what went
 * into one goes to what heard it. They come before the nodes go, so a sound
 * that is held goes on. Not where that hears it already, or where
 * the cable was taken as well (`pulled`, the inputs).
 */
export function closedLines(model: Wired, gone: ReadonlySet<string>, pulled: ReadonlySet<string> = new Set()): string[] {
    const { patch } = model;
    /** Where the signal of an output comes from, once what goes is gone. */
    const source = (from: string, seen: ReadonlySet<string> = new Set()): string | undefined => {
        const [node, port] = splitRef(from);
        if (!gone.has(node)) return from;
        const kind = kindOf(model, node);
        const passes = effectOf(kind) ?? noteEffectOf(kind);
        const into = passes?.out.name === port ? `${node}.${passes.in.name}` : undefined;
        const before = into && !pulled.has(into) && !seen.has(node) ? patch.wires.get(into) : undefined;
        return before && source(before, new Set([...seen, node]));
    };
    const joints = jointsOf(patch);
    return [...patch.wires].flatMap(([to, from]) => {
        const [target] = splitRef(to);
        if (!gone.has(splitRef(from)[0]) || gone.has(target) || pulled.has(to)) return [];
        const before = source(from);
        if (!before || splitRef(before)[0] === target) return [];
        return wiresInto(patch, endOf(joints, to), joints).some((wire) => wire.from === before) ? [] : [`unwire ${to}`, `wire ${before} -> ${to}`];
    });
}

/** The input the cable into `to` is seen to end in: behind the joints that add cables up. */
export function endOf(joints: ReadonlyMap<string, string>, to: string): string {
    const next = joints.get(splitRef(to)[0]);
    return next === undefined ? to : endOf(joints, next);
}
