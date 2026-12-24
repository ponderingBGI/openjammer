/**
 * Bundled cables: several ordinary wires between the same two nodes, shown
 * and edited as one cable (`docs/bundled-cables.md`).
 *
 * The core has one wire per input and fixed ports, and that stays: nothing
 * here is saved or sent but plain `wire` and `unwire` lines. Pure functions
 * only: which wires make one cable, which outputs a node's bundle handle
 * carries, where a bundle dropped on a node goes, and the lines for it.
 */

import type { Connection, ConnectionType } from '../engine/types';
import { afterStrip, seenCables } from './backstage';
import type { CoreModel } from './projection';
import { chooses, turns } from './joins';
import { splitRef, type Kind, type KindPort } from './protocol';
import { isGroupKind } from './coreGroups';
import { KEYS_KIND, ROW_OUTPUTS } from './keysModes';

/** Several wires from one node to another, of one type: drawn as one cable. */
export interface Rope {
    /** `source>target>type`: the same for the same two nodes, whatever wires come and go. */
    key: string;
    sourceNodeId: string;
    targetNodeId: string;
    type: ConnectionType;
    /** The wires, in the order they were found. */
    wires: Connection[];
}

/** The key of the cable a wire belongs to. */
export const ropeKey = (wire: Pick<Connection, 'sourceNodeId' | 'targetNodeId' | 'type'>) =>
    `${wire.sourceNodeId}>${wire.targetNodeId}>${wire.type}`;

/**
 * The wires of one level, as cables: each wire alone, or ropes of two or
 * more between the same two nodes with the same colour. One pass, so a level
 * of thousands of wires is worked out at once; a level with no rope gives
 * back every wire as it was, in its order.
 */
export function cablesOf(wires: Iterable<Connection>): { single: Connection[]; ropes: Rope[] } {
    const byKey = new Map<string, Connection[]>();
    const order: string[] = [];
    for (const wire of wires) {
        const key = ropeKey(wire);
        const found = byKey.get(key);
        if (found) found.push(wire);
        else {
            byKey.set(key, [wire]);
            order.push(key);
        }
    }
    const single: Connection[] = [];
    const ropes: Rope[] = [];
    for (const key of order) {
        const list = byKey.get(key)!;
        if (list.length === 1) single.push(list[0]!);
        else ropes.push({ key, sourceNodeId: list[0]!.sourceNodeId, targetNodeId: list[0]!.targetNodeId, type: list[0]!.type, wires: list });
    }
    return { single, ropes };
}

/**
 * The outputs a node's bundle handle carries, in order, or none: the rows of
 * a `keys.in` (the old keyboard's bundle), and every output of a group when
 * it has two or more (the old container's output panel).
 */
export function bundleOutputs(kind: Kind | undefined): string[] {
    if (!kind) return [];
    if (kind.id === KEYS_KIND) return kind.out.filter((port) => ROW_OUTPUTS.includes(port.name)).map((port) => port.name);
    if (isGroupKind(kind) && kind.out.length > 1) return kind.out.map((port) => port.name);
    return [];
}

/** The colour a bundle of a kind's outputs is drawn in: theirs when they share one, else universal. */
export function bundleColour(kind: Kind | undefined, outputs: readonly string[]): ConnectionType {
    const flows = new Set(outputs.map((name) => kind?.out.find((port) => port.name === name)?.flow));
    if (flows.size !== 1 || flows.has(undefined)) return 'universal';
    return flows.has('stream') ? 'audio' : 'control';
}

/** Whether an output may be wired to an input: the same flow, and for values and events the same type. */
export function carries(output: KindPort, input: KindPort): boolean {
    return output.flow === input.flow && (output.flow === 'stream' || output.type === input.type);
}

/**
 * The name of the input an output goes to when nobody says which: its own. But
 * a keyboard's `sustain` is its pedal, and a `sustain` that rests above 0 is
 * the level of an envelope: with the pedal up every held note would go silent.
 */
export function inputNameFor(output: string, inputs: readonly KindPort[]): string | null {
    if (output !== 'sustain') return output;
    if (inputs.some((input) => input.name === 'pedal')) return 'pedal';
    return inputs.some((input) => input.name === 'sustain' && !input.default) ? 'sustain' : null;
}

/** Whether an input takes an output, as it is or turned into what it needs (`joins.ts`): notes that set a number. */
export const takes = (output: KindPort, input: KindPort): boolean => carries(output, input) || turns(output, input);

/**
 * The input a cable goes into when it is let go on a card and on none of its
 * sockets, or null when nothing there fits. A free one, before one where it
 * would add up or take another's place; then the one of its own name, then one
 * the card shows (`seen`), then how much before which of a few, and else the
 * first. Of an output nobody knows (an empty slot) it is the first free one.
 */
export function fitIn(output: KindPort | undefined, inputs: readonly KindPort[], free: (input: string) => boolean, seen: (input: KindPort) => boolean): string | null {
    const name = output && inputNameFor(output.name, inputs);
    const least = (input: KindPort) => [!free(input.name), input.name !== name, !seen(input) || input.from !== undefined, chooses(input)].reduce((sum, worse) => sum * 2 + Number(worse), 0);
    return first(inputs.filter((input) => !output || carries(output, input)), least)?.name ?? null;
}

/** The output a cable pulled from `input` comes from when it is let go on a card, or null: the one of its name, then one the card shows, and else the first. */
export function fitOut(input: KindPort | undefined, kind: Kind, seen: (output: string) => boolean): string | null {
    const least = (output: KindPort) => Number(!input || inputNameFor(output.name, [input]) !== input.name) * 2 + Number(!seen(output.name));
    return first(kind.out.filter((output) => !input || carries(output, input)), least)?.name ?? null;
}

/** The first of those with the least. */
const first = (ports: readonly KindPort[], least: (port: KindPort) => number): KindPort | undefined => ports.reduce<KindPort | undefined>((best, port) => (best && least(best) <= least(port) ? best : port), undefined);

/**
 * Where a bundle's outputs go on a node, as `[output, input]` pairs.
 *
 * Only free inputs (no wire in) are taken, each once. First every output
 * that has an input of its own name that carries it; then, in order, each
 * output left to the next free input that carries it, from `start` (the
 * input it was dropped on, as the old app grew an instrument's inputs from
 * there) round to the inputs before it. Outputs that are wired nowhere yet
 * go first in that second pass: the rows dropped on three instruments, one
 * after another, give each its own row. An output with no match is left out.
 */
export function matchBundle(
    outputs: readonly KindPort[],
    inputs: readonly KindPort[],
    free: (input: string) => boolean,
    wiredOutput: (output: string) => boolean = () => false,
    start?: string,
): Array<[string, string]> {
    const taken = new Set<string>();
    const pairs: Array<[string, string]> = [];
    const left: KindPort[] = [];
    for (const output of outputs) {
        const name = inputNameFor(output.name, inputs);
        const same = inputs.find((input) => input.name === name && free(input.name) && carries(output, input));
        if (same && !taken.has(same.name)) {
            taken.add(same.name);
            pairs.push([output.name, same.name]);
        } else left.push(output);
    }
    const from = Math.max(0, inputs.findIndex((input) => input.name === start));
    const round = [...inputs.slice(from), ...inputs.slice(0, from)];
    const ordered = [...left.filter((o) => !wiredOutput(o.name)), ...left.filter((o) => wiredOutput(o.name))];
    for (const output of ordered) {
        const input = round.find((i) => !taken.has(i.name) && free(i.name) && carries(output, i));
        if (!input) continue;
        taken.add(input.name);
        pairs.push([output.name, input.name]);
    }
    // In the order of the outputs, so the lines read as the bundle does.
    const at = new Map(outputs.map((o, i) => [o.name, i]));
    return pairs.sort((a, b) => at.get(a[0])! - at.get(b[0])!);
}

/** What two cards are joined by without being asked which: sound, notes, pictures. Never a number, which is somebody's dial. */
const SPEAKS = [
    (port: KindPort) => port.flow === 'stream',
    (port: KindPort) => port.flow === 'event' && port.type === 'note',
    (port: KindPort) => port.flow === 'value' && port.type === 'picture',
];

/** Whether a cable here says what the card is for, not how one of its dials stands. */
export const speaks = (port: KindPort): boolean => SPEAKS.some((is) => is(port));

/**
 * The cables that join one node to another when nobody says which, as
 * `[output, input]` pairs: one each for sound, notes and pictures, by the same
 * name where there is one and else the first output into the first input that
 * is free. Notes take with them what is played along with them (`bend`, and
 * `sustain`, the pedal). Two nodes that share only a trigger are joined by
 * that. Empty when nothing of one goes into the other.
 */
export function joinOf(from: Kind | undefined, to: Kind | undefined, free: (input: string) => boolean): Array<[string, string]> {
    if (!from || !to) return [];
    const inputs = to.in.filter((port) => free(port.name));
    const pair = (is: (port: KindPort) => boolean): Array<[string, string]> => {
        const [outs, ins] = [from.out.filter(is), inputs.filter(is)];
        const out = outs.find((o) => ins.some((i) => i.name === o.name)) ?? outs[0];
        const into = ins.find((i) => i.name === out?.name) ?? ins[0];
        return out && into ? [[out.name, into.name]] : [];
    };
    const [sound, notes, pictures] = SPEAKS.map(pair);
    const along = notes!.length ? from.out.filter((o) => o.flow === 'value' && !speaks(o)).flatMap((o): Array<[string, string]> => {
        const into = inputs.find((i) => i.name === inputNameFor(o.name, to.in) && carries(o, i));
        return into ? [[o.name, into.name]] : [];
    }) : [];
    const pairs = [...sound!, ...notes!, ...along, ...pictures!];
    return pairs.length ? pairs : pair((port) => port.flow === 'event' && port.type === 'trigger');
}

/** A node's kind at a level. */
const kindOf = (model: CoreModel, node: string): Kind | undefined => model.kinds.get(model.patch.nodes.get(node)?.kind ?? '');

/** Whether any wire of a level comes from `ref`. */
function readsFrom(model: CoreModel, ref: string): boolean {
    for (const from of model.patch.wires.values()) if (from === ref) return true;
    return false;
}

/**
 * The lines that wire `outputs` of `source` to `target` (local names at one
 * level), matched by {@link matchBundle}; `unwire` inputs are let go first,
 * in the same edit (a cable moved from another node, whose wires came from
 * the outputs `moving`). Null when nothing matches: nothing is asked for.
 * Inputs that `unwire` frees on the target count as free.
 */
export function bundleLines(
    model: CoreModel,
    source: string,
    outputs: readonly string[],
    target: string,
    options: { start?: string; unwire?: readonly string[]; moving?: readonly string[] } = {},
): string[] | null {
    const from = kindOf(model, source);
    const to = kindOf(model, target);
    if (!from || !to || source === target) return null;
    const unwire = (options.unwire ?? []).filter((ref) => model.patch.wires.has(ref));
    const freed = new Set(unwire);
    const ports = outputs.map((name) => from.out.find((port) => port.name === name)).filter((port): port is KindPort => port !== undefined);
    const free = (input: string) => !model.patch.wires.has(`${target}.${input}`) || freed.has(`${target}.${input}`);
    const moving = new Set(options.moving);
    const wired = (output: string) => !moving.has(`${source}.${output}`) && readsFrom(model, `${source}.${output}`);
    const pairs = matchBundle(ports, to.in, free, wired, options.start);
    if (!pairs.length) return null;
    return [...unwire.map((ref) => `unwire ${ref}`), ...pairs.map(([output, input]) => `wire ${afterStrip(model.patch, `${source}.${output}`)} -> ${target}.${input}`)];
}

/**
 * The lines that move a cable's wires (`inputs`, the ids of its cables on the
 * canvas, all from one node) to another node: the outputs they come from, matched there.
 * Null when the target is where they are, or nothing there matches. With
 * `from` (what each input came from when the cable was picked up), also null
 * when any of them has changed since: the move is all or nothing, and never
 * carries a wire someone else put there in the meantime.
 */
export function moveRopeLines(model: CoreModel, inputs: readonly string[], target: string, start?: string, from?: readonly string[]): string[] | null {
    const seen = seenCables(model.patch);
    if (from && (from.length !== inputs.length || inputs.some((ref, at) => seen.get(ref)?.from !== from[at]))) return null;
    const sources = inputs.map((ref) => seen.get(ref)?.from).filter((ref): ref is string => ref !== undefined);
    if (!sources.length) return null;
    const [source] = splitRef(sources[0]!);
    if (sources.some((ref) => splitRef(ref)[0] !== source)) return null;
    if (inputs.some((ref) => splitRef(seen.get(ref)?.to ?? ref)[0] === target)) return null;
    const outputs = [...new Set(sources.map((ref) => splitRef(ref)[1]))];
    return bundleLines(model, source, outputs, target, { start, unwire: inputs, moving: sources });
}
