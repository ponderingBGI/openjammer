/**
 * One fader that turns many dials at once, from one mood of the patch to
 * another (`ctl.morph`): what a hand that turns a dial means to it, as lines
 * for the engine. Pure: no store, no session.
 *
 * - While an end of the fader listens, a dial that is turned joins it: the end
 *   gets what the hand sets, the other end keeps what the dial held.
 * - A dial that has joined can still be turned. It goes to where the hand puts
 *   it, and the end the fader is nearer to is what gives way.
 */

import { faceForKind } from './faces';
import { dialOf, holdOf } from './joins';
import { MORPH_PLACES } from './liveFaces';
import { isNumberInput, numberOf, type CoreModel } from './projection';
import { formatNumber, parseConst, parseOp, splitRef, type KindPort } from './protocol';

export const MORPH_KIND = 'ctl.morph';
const PLACES = Array.from({ length: MORPH_PLACES }, (_, i) => i + 1);

/** An end of the fader: `a` with it on the left, `b` on the right. */
export type End = 'a' | 'b';
/** The end that listens to dials being turned, of a fader (`node`, by its id at its level). */
export interface Listening {
    node: string;
    end: End;
}

/** Which place an output is of: 3 for `v3`, 0 for another. */
const placeOf = (output: string): number => {
    const place = Number(/^v(\d+)$/.exec(output)?.[1] ?? 0);
    return place <= MORPH_PLACES ? place : 0;
};

/** Whether a port of a `ctl.morph` is of one of its places: its card draws them all as lines, and lists none. */
export const isMorphPlace = (kind: string | undefined, port: string): boolean =>
    kind === MORPH_KIND && (port === 'log' || (/^[abv]\d+$/.test(port)));

/** Where a cable goes, for the sockets a card shows at rest (`restSockets.ts`): those of a fader leave it at one, whatever dial they go to. */
export const placeOfCable = (kind: string | undefined, port: string, other: string): string => (isMorphPlace(kind, port) ? '' : other);

/** The fader and its place that turn an input, by the output wired into it. */
export function morphAt(model: CoreModel, from: string | undefined): { node: string; place: number } | null {
    if (!from) return null;
    const [node, output] = splitRef(from);
    const place = placeOf(output);
    return place && model.patch.nodes.get(node)?.kind === MORPH_KIND ? { node, place } : null;
}

/** What a place gives with the fader `t` of its way along, as the kind works it out. */
export function between(a: number, b: number, t: number, log: boolean): number {
    if (t <= 0) return a;
    if (t >= 1) return b;
    return log && a > 0 && b > 0 ? a * (b / a) ** t : a * (1 - t) + b * t;
}

/** What `a` has to be for a place to give `value` at `t`, with the other end at `b`: {@link between} the other way round. */
function endFor(value: number, b: number, t: number, log: boolean): number {
    if (t <= 0) return value;
    return log && value > 0 && b > 0 ? b * (value / b) ** (1 / (1 - t)) : (value - b * t) / (1 - t);
}

/** Whether a dial goes by equal ratios, as its knob does (`AutoParamPanel`). */
const isLog = ({ min, max }: Range): boolean => min !== undefined && max !== undefined && min > 0 && max / min >= 100;

interface Range {
    min?: number;
    max?: number;
}

/** The input a line sets or a cable ends in, when it is an amount a fader can turn, with the range its dial has. */
function dialAt(model: CoreModel, to: string): (Range & { now: number }) | null {
    const [node, input] = splitRef(to);
    const kind = model.kinds.get(model.patch.nodes.get(node)?.kind ?? '');
    const port = kind?.in.find(({ name }) => name === input);
    if (!kind || !port || !goesAlong(port)) return null;
    const range = faceForKind(kind.id)?.bind.find((binding) => binding.port === input)?.range;
    return { min: range?.[0] ?? port.min, max: range?.[1] ?? port.max, now: numberOf(model, undefined, node, input) };
}

/** An amount goes along, and a switch turns over half way. Between the words of a longer choice there is nothing. */
const goesAlong = (port: KindPort) => isNumberInput(port) && (port.choices?.length ?? 2) === 2;

const logsOf = (model: CoreModel, node: string) => Math.trunc(numberOf(model, undefined, node, 'log'));
const isLogPlace = (logs: number, place: number) => Math.floor(logs / 2 ** (place - 1)) % 2 === 1;

/** What a dial that joined holds with the fader `now` of its way along. */
function heldAt(model: CoreModel, node: string, place: number, now: number): number {
    const end = (which: End) => numberOf(model, undefined, node, `${which}${place}`);
    return between(end('a'), end('b'), now, isLogPlace(logsOf(model, node), place));
}

/** The first place of a fader that nothing is wired to and none of `but`, or 0. */
export function freePlace(model: CoreModel, node: string, but?: ReadonlySet<number>): number {
    const wired = new Set(model.patch.wires.values());
    return PLACES.find((place) => !but?.has(place) && !wired.has(`${node}.v${place}`)) ?? 0;
}

/** The lines that lay a place out for a dial: what it holds at either end, and how it goes between them. `logs` is how the places go so far, and how they go then. */
function placeLines(logs: number, node: string, place: number, dial: Range, ends: Record<End, number>): { lines: string[]; logs: number } {
    const wanted = logs + (Number(isLog(dial)) - Number(isLogPlace(logs, place))) * 2 ** (place - 1);
    const lines = [
        `set ${node}.a${place} ${formatNumber(ends.a)}`,
        `set ${node}.b${place} ${formatNumber(ends.b)}`,
        ...(wanted === logs ? [] : [`set ${node}.log ${formatNumber(wanted)}`]),
    ];
    return { lines, logs: wanted };
}

const FULL = { refused: `this fader turns ${MORPH_PLACES} dials already: a second one takes more` };

/**
 * A cable from an output of a fader to a dial: the output to wire, one that
 * nothing else reads, and the lines that make both ends hold what the dial
 * does, so nothing sounds different until one of them is turned. A dial that
 * has joined this fader keeps its place.
 */
export function morphWire(model: CoreModel, from: string, to: string): { from: string; lines: string[] } | { refused: string } {
    const [node] = splitRef(from);
    const dial = morphAt(model, from) && dialAt(model, to);
    if (!dial) return { from, lines: [] };
    const joined = model.patch.wires.get(holdOf(model.patch, to));
    if (joined && morphAt(model, joined)?.node === node) return { from: joined, lines: [] };
    const place = freePlace(model, node);
    if (!place) return FULL;
    return { from: `${node}.v${place}`, lines: placeLines(logsOf(model, node), node, place, dial, { a: dial.now, b: dial.now }).lines };
}

/** The model with every dial of `id` that has joined a fader at what the fader gives it now, so that a turn is told from none. `now` says where a fader is. */
export function asHeld(model: CoreModel, id: string, now: (node: string) => number): CoreModel {
    const node = model.patch.nodes.get(id);
    const held = node && [...model.patch.wires].flatMap(([to, from]) => {
        const by = morphAt(model, from);
        const [target, input] = by ? splitRef(dialOf(model.patch, to)) : ['', ''];
        if (target !== id) return [];
        return by ? [[input, formatNumber(heldAt(model, by.node, by.place, now(by.node)))] as const] : [];
    });
    if (!node || !held?.length) return model;
    const nodes = new Map(model.patch.nodes).set(id, { ...node, sets: new Map([...node.sets, ...held]) });
    return { ...model, patch: { ...model.patch, nodes } };
}

/** Lines as a hand asked for them, with those that set a dial of a fader set the fader instead. `now` says where a fader is on its way. */
export function morphLines(model: CoreModel, lines: readonly string[], listening: Listening | null, now: (node: string) => number): string[] | { refused: string } {
    const all: string[] = [];
    // A dial that joins takes a place from the next one, and adds how it goes to how the others do.
    const taken = new Set<number>();
    let logs = listening ? logsOf(model, listening.node) : 0;
    for (const line of lines) {
        const op = parseOp(line);
        const value = op?.op === 'set' ? parseConst(op.value) : null;
        const turned = op?.op === 'set' && value?.type === 'number' ? turn(op.ref, value.value) : null;
        if (turned && 'refused' in turned) return turned;
        all.push(...(turned ?? [line]));
    }
    return all;

    function turn(to: string, value: number): string[] | { refused: string } | null {
        // One that something moves joins as what the movement goes around.
        const hold = holdOf(model.patch, to);
        const from = model.patch.wires.get(hold);
        const by = morphAt(model, from);
        if (by) {
            const listens = listening?.node === by.node ? listening.end : null;
            const t = now(by.node);
            const end = listens ?? (t < 0.5 ? 'a' : 'b');
            const other = numberOf(model, undefined, by.node, `${end === 'a' ? 'b' : 'a'}${by.place}`);
            const log = isLogPlace(logsOf(model, by.node), by.place);
            const { min = -Infinity, max = Infinity } = dialAt(model, to) ?? {};
            const wanted = listens ? value : endFor(value, other, end === 'a' ? t : 1 - t, log);
            return [`set ${by.node}.${end}${by.place} ${formatNumber(Math.min(max, Math.max(min, wanted)))}`];
        }
        if (!listening || from || model.patch.nodes.get(listening.node)?.kind !== MORPH_KIND || model.patch.nodes.get(splitRef(to)[0])?.kind === MORPH_KIND) return null;
        const dial = dialAt(model, to);
        if (!dial) return null;
        const place = freePlace(model, listening.node, taken);
        if (!place) return FULL;
        taken.add(place);
        const ends = listening.end === 'a' ? { a: value, b: dial.now } : { a: dial.now, b: value };
        const laid = placeLines(logs, listening.node, place, dial, ends);
        logs = laid.logs;
        return [...laid.lines, `wire ${listening.node}.v${place} -> ${hold}`];
    }
}

/** A dial that has joined, as its fader's card draws it: how high it is at either end, 0 to 1, and what it is called. */
export interface Joined {
    place: number;
    to: string;
    a: number;
    b: number;
}

/** The dials a fader turns, each once, in the order they joined. */
export function joinedTo(model: CoreModel, node: string): Joined[] {
    const found = new Map<number, Joined>();
    for (const [end, from] of model.patch.wires) {
        const by = morphAt(model, from);
        if (by?.node !== node || found.has(by.place)) continue;
        const to = dialOf(model.patch, end);
        const [a, b] = (['a', 'b'] as const).map((end) => numberOf(model, undefined, node, `${end}${by.place}`)) as [number, number];
        const dial = dialAt(model, to);
        // What has no ends of its own goes from the lower of the two to the higher.
        const [min, max] = [dial?.min ?? Math.min(a, b), dial?.max ?? Math.max(a, b)];
        const log = isLogPlace(logsOf(model, node), by.place) && min > 0;
        const high = (value: number) => {
            const along = log ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min);
            return Number.isFinite(along) ? Math.min(1, Math.max(0, along)) : 0.5;
        };
        found.set(by.place, { place: by.place, to, a: high(a), b: high(b) });
    }
    return [...found.values()].sort((one, other) => one.place - other.place);
}
