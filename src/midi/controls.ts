/**
 * The controls of a device and the outputs of its `midi.in`. The node has 48
 * outputs a map can give (`k1`..`k16`, `f1`..`f8`, `p1`..`p16`, `b1`..`b8`);
 * a device may have more controls than that, and only a wired one needs an
 * output. So the map is written as a cable lands, never before: what the
 * control sends, the range of what it now turns, and the value it had, which
 * holds until a hand turns the control. Pure: no store, no engine.
 */

import { formatNumber } from '../core/protocol';
import { readSource, sameSource, type Control, type ControlType } from './devices';

const count = (letter: string, n: number) => Array.from({ length: n }, (_, i) => `${letter}${i + 1}`);

/** The outputs a map gives, as the engine names them (`core/oj-notes`). */
export const MAPPED_OUTPUTS: readonly string[] = [...count('k', 16), ...count('f', 8), ...count('p', 16), ...count('b', 8)];

const MAPPED = new Set(MAPPED_OUTPUTS);

/** Whether an output of a kind is one a map gives (only `midi.in` has them). */
export function isMappedOutput(kind: string | undefined, output: string): boolean {
    return kind === 'midi.in' && MAPPED.has(output);
}

const LETTER: Readonly<Record<ControlType, string>> = { knob: 'k', fader: 'f', pad: 'p', button: 'b', wheel: 'f', keys: '' };

/** What an output of a `midi.in` always gives, map or not. */
const ALWAYS: Readonly<Record<string, string>> = { bend: 'bend', wheel: '1' };

/** The output a control has with no map, or none: the pitch and the modulation wheel play what the keys play. */
export const outputWithoutMap = (source: string): string | undefined => Object.keys(ALWAYS).find((output) => sameSource(ALWAYS[output]!, source));

/** An entry of a map: what is heard, the range it gives, and what it gives until it is first moved. */
export interface Entry {
    source: string;
    low: number;
    high: number;
    /** The range is gone through by ratio, as pitch and time are heard. */
    ratio: boolean;
    start: number | null;
    /** Each press changes it from one end to the other, as a switch does: a pad on a mute. */
    toggle?: true;
    /** Somebody gave the control to what it turns (`k3!`, a word the engine passes over): it stays there when the app's own go on to another instrument. */
    byHand?: true;
}

/** Read a map as the engine does: an entry it would not understand is left out, the last one for an output counts. */
export function readMap(text: string): Map<string, Entry> {
    const map = new Map<string, Entry>();
    const words = text.split(/[\s,;]+/);
    for (const word of words) {
        const found = /^([kfpb]\d+)=([^:~t]+)(t?)(?::(-?[\d.]+)\.\.(-?[\d.]+)(x?))?(?:~(-?[\d.]+))?$/.exec(word);
        if (!found || !MAPPED.has(found[1]!) || !readSource(found[2]!)) continue;
        const [low, high] = found[4] === undefined ? [0, 1] : [Number(found[4]), Number(found[5])];
        map.set(found[1]!, { source: found[2]!, low, high, ratio: found[6] === 'x', start: found[7] === undefined ? null : Number(found[7]), ...(found[3] && { toggle: true }) });
    }
    for (const [output, entry] of map) if (words.includes(`${output}!`)) entry.byHand = true;
    return map;
}

/** A map as the engine reads it, in the order of its outputs. */
export function writeMap(map: ReadonlyMap<string, Entry>): string {
    return MAPPED_OUTPUTS.flatMap((output) => {
        const entry = map.get(output);
        if (!entry) return [];
        const range = entry.low === 0 && entry.high === 1 && !entry.ratio ? '' : `:${formatNumber(entry.low)}..${formatNumber(entry.high)}${entry.ratio ? 'x' : ''}`;
        return [`${output}=${entry.source}${entry.toggle ? 't' : ''}${range}${entry.start === null ? '' : `~${formatNumber(entry.start)}`}`, ...(entry.byHand ? [`${output}!`] : [])];
    }).join(' ');
}

const alike = (a: Entry | undefined, b: Entry | undefined, but: Partial<Entry> = {}) => a !== undefined && b !== undefined && writeMap(new Map([['k1', { ...a, ...but }]])) === writeMap(new Map([['k1', { ...b, ...but }]]));

/**
 * The map a step back leaves: only the controls the step changed (`after` it,
 * `before` it) go back. The others may have gone on to another instrument
 * since, and one that turns what it did then stays where the hand left it.
 */
export function mapBack(now: string, after: string, before: string): string {
    const [is, left, was] = [readMap(now), readMap(after), readMap(before)];
    const next = new Map<string, Entry>();
    for (const output of MAPPED_OUTPUTS) {
        const there = is.get(output);
        const then = was.get(output);
        const stood = left.get(output);
        const untouched = alike(stood, then) || (!stood && !then);
        const moved = alike(there, then, { start: null }) && !alike(stood, then, { start: null });
        const entry = untouched || moved ? there : then;
        if (entry) next.set(output, entry);
    }
    return writeMap(next);
}

/**
 * The outputs each control stands for, the first being the one a new cable
 * starts from. A control the map gives keeps its outputs; the one a hand is on
 * (`first`) is next, so that it has one however many the device has; the others
 * take the output of their own number while it is free, or any that is.
 */
export function outputsOf(controls: readonly Control[], map: ReadonlyMap<string, Entry>, first = -1): string[][] {
    const outputs: string[][] = controls.map(() => []);
    const free = new Set(MAPPED_OUTPUTS);
    for (const [output, entry] of map) {
        const at = controls.findIndex((control) => sameSource(control[2], entry.source));
        free.delete(output);
        if (at >= 0) outputs[at]!.push(output);
    }
    // Knob 1 is `k1`: an endless one, which most devices keep for their menus, is counted after those that say where they are.
    const endless = (at: number) => (readSource(controls[at]![2])?.steps ? 1 : 0);
    const numbers = new Map<ControlType, number>();
    const own: string[] = [];
    for (const at of controls.map((_, i) => i).sort((a, b) => endless(a) - endless(b) || a - b)) {
        const [type] = controls[at]!;
        numbers.set(type, (numbers.get(type) ?? 0) + 1);
        own[at] = `${LETTER[type]}${numbers.get(type)}`;
    }
    const take = (at: number, output: string | undefined) => {
        if (output === undefined || !free.delete(output)) return;
        outputs[at]!.push(output);
    };
    const without = controls.flatMap(([type, , source], at) => {
        if (type === 'keys' || outputs[at]!.length) return [];
        const always = outputWithoutMap(source);
        if (always) outputs[at]!.push(always);
        return always ? [] : [at];
    });
    if (without.includes(first)) take(first, free.has(own[first]!) ? own[first] : [...free][0]);
    for (const at of without) if (!outputs[at]!.length) take(at, own[at]);
    for (const at of without) if (!outputs[at]!.length) take(at, [...free][0]);
    return outputs;
}

/**
 * A map whose controls are heard by every number they send, or null when it
 * is so: one written before the device was known knows a control by the number
 * of the mode it was in. A control two entries tell apart by its numbers stays
 * two.
 */
export function widened(map: ReadonlyMap<string, Entry>, controls: readonly Control[]): Map<string, Entry> | null {
    const next = new Map(map);
    let changed = false;
    for (const [, , source] of controls) {
        const own = [...map].filter(([, entry]) => sameSource(entry.source, source));
        if (!own.length || own[0]![1].source === source || !source.includes('|') || own.some(([, entry]) => entry.source !== own[0]![1].source)) continue;
        for (const [output, entry] of own) next.set(output, { ...entry, source });
        changed = true;
    }
    return changed ? next : null;
}

/** What a control turns: the range of an input and what it holds now. */
export interface Turned {
    /** It is on or off, and stays so: what is pressed changes it with each press. */
    flips?: boolean;
    min?: number;
    max?: number;
    now: number;
}

/** The entry of a control that turns an input, as a dial of that input would go. */
export function entryFor(source: string, turned: Turned): Entry {
    const { min, max, now } = turned;
    if (min === undefined || max === undefined) return { source, low: 0, high: 1, ratio: false, start: null };
    return { source, low: min, high: max, ratio: min > 0 && max / min >= 100, start: Math.min(max, Math.max(min, now)) };
}

/**
 * Join an output of a `midi.in` to an input: the output to wire and the map
 * that makes it fit. An output that turns something else already keeps its
 * range, and the control gets one more output for this. `null` when the wire
 * needs no map: the output gives what it gives, and the input is made for it.
 */
export function joined(options: {
    controls: readonly Control[];
    map: ReadonlyMap<string, Entry>;
    output: string;
    first: number;
    input: { name: string } & Turned;
    /** Whether a wire other than the one being laid reads an output. */
    read: (output: string) => boolean;
}): { output: string; map: Map<string, Entry> } | null {
    const { controls, map, output, first, input, read } = options;
    if (output === input.name || (!MAPPED.has(output) && !(output in ALWAYS))) return null;
    const at = outputsOf(controls, map, first).findIndex((outputs) => outputs.includes(output));
    const source = map.get(output)?.source ?? ALWAYS[output] ?? controls[at]?.[2];
    if (!source) return null;
    const pressed = /^[pb]\d/.test(output) || ['pad', 'button'].includes(controls[at]?.[0] ?? '');
    const entry: Entry = { ...entryFor(source, input), ...(input.flips && pressed && { toggle: true }), byHand: true };
    const fits = (other: Entry | undefined) => other !== undefined && sameSource(other.source, source) && other.low === entry.low && other.high === entry.high && other.ratio === entry.ratio && other.toggle === entry.toggle;
    const next = new Map(map);
    if (MAPPED.has(output) && (!read(output) || fits(map.get(output)))) {
        if (!read(output)) next.set(output, entry);
        return { output, map: next };
    }
    const spare = MAPPED_OUTPUTS.find((other) => !read(other) && (!map.has(other) || sameSource(map.get(other)!.source, source)));
    if (!spare) return null;
    next.set(spare, entry);
    return { output: spare, map: next };
}

/** Where a value is in the range of an entry, 0 to 1: how far its control is turned. */
export function partOf(entry: Entry, value: number): number {
    if (entry.high === entry.low) return 0;
    const part = entry.ratio ? Math.log(value / entry.low) / Math.log(entry.high / entry.low) : (value - entry.low) / (entry.high - entry.low);
    return Math.min(1, Math.max(0, part));
}
