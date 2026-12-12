/**
 * Controllers on the core: a `midi.in` node's `map` gives twenty fixed
 * outputs, eight knobs `k1`..`k8`, four faders `f1`..`f4` and eight pads
 * `p1`..`p8`, each from a controller (`k1=74`) or the velocity of a key
 * (`p1=n36`). A device preset is that map as one text constant; a person
 * binds one more with `bind` (`oj/host/midi.in/README.md`).
 *
 * The canvas shows only the outputs a map gives or a wire reads, so a plain
 * MIDI in is not twenty rows taller.
 */

import { ROW_OUTPUTS } from './keysModes';

/** The outputs a map gives, in the order the engine writes them. */
export const MAPPED_OUTPUTS = [
    'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8',
    'f1', 'f2', 'f3', 'f4',
    'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8',
] as const;

/** One output a map can give. */
export type MappedOutput = (typeof MAPPED_OUTPUTS)[number];

const MAPPED = new Set<string>(MAPPED_OUTPUTS);

/** Whether an output of a kind is one a map gives (only `midi.in` has them). */
export function isMappedOutput(kind: string, output: string): boolean {
    return kind === 'midi.in' && MAPPED.has(output);
}

/**
 * Read a map as the engine does: `<output>=<n>` or `<output>=n<key>`, split by
 * spaces, commas or semicolons; the last entry for an output counts and
 * anything else is left out.
 */
export function readMap(text: string): Map<MappedOutput, string> {
    const map = new Map<MappedOutput, string>();
    for (const entry of text.split(/[\s,;]+/)) {
        // Split at the first `=` as the engine does: `k1=74=bad` gives `74=bad`, which is no entry.
        const at = entry.indexOf('=');
        const output = at < 0 ? '' : entry.slice(0, at);
        const value = entry.slice(at + 1);
        if (!output || at < 0 || !MAPPED.has(output)) continue;
        const key = /^n(\d+)$/.exec(value);
        const number = key ? Number(key[1]) : /^\d+$/.test(value) ? Number(value) : NaN;
        if (!Number.isInteger(number) || number > 127) continue;
        map.set(output as MappedOutput, key ? `n${number}` : String(number));
    }
    return map;
}

/** Write a map back, in the engine's order, with one output given (or taken off, with `null`). */
export function mapWith(text: string, output: MappedOutput, entry: string | null): string {
    const map = readMap(text);
    if (entry === null) map.delete(output);
    else map.set(output, entry);
    return MAPPED_OUTPUTS.filter((o) => map.has(o)).map((o) => `${o}=${map.get(o)}`).join(' ');
}

/** What a person reads for an entry: `CC 74`, or a key's note number. */
export function entryLabel(entry: string): string {
    return entry.startsWith('n') ? `note ${entry.slice(1)}` : `CC ${entry}`;
}

/**
 * The MiniLab 3's map, from the device-tested map the old face used: its
 * eight knobs, four faders, and the eight pads of bank A (keys 36 to 43,
 * which it sends on channel 10).
 */
export const MINILAB3_MAP =
    'k1=74 k2=71 k3=76 k4=77 k5=93 k6=18 k7=19 k8=16 f1=82 f2=83 f3=85 f4=17 p1=n36 p2=n37 p3=n38 p4=n39 p5=n40 p6=n41 p7=n42 p8=n43';

/** A device preset on the core: the map a `midi.in` for it starts with, and the name it looks for. */
export interface CorePreset {
    id: string;
    /** The `name` a node for it hears, when no connected device is chosen. */
    name: string;
    map: string;
}

/** The presets the core draws: the MiniLab 3, and any other device as it is. */
export const CORE_PRESETS: Readonly<Record<string, CorePreset>> = {
    'arturia-minilab-3': { id: 'arturia-minilab-3', name: 'Minilab3', map: MINILAB3_MAP },
};

/** Whether a device name is a MiniLab 3's ("Minilab3 MIDI", "Arturia MiniLab 3"). */
export function isMiniLab(name: string): boolean {
    return /mini\s*lab\s*3?/i.test(name);
}

/**
 * The outputs to show of a node: every output but the mapped ones its map
 * does not give and no wire reads.
 */
export function shownOutputs<T extends { name: string }>(kind: string, outputs: readonly T[], map: string, wired: (output: string) => boolean): T[] {
    if (kind !== 'midi.in') return [...outputs];
    const given = readMap(map);
    return outputs.filter((port) => !MAPPED.has(port.name) || given.has(port.name as MappedOutput) || wired(port.name));
}

/**
 * Outputs a kind's card shows as sockets only while a wire reads them, or
 * while a wire from an input is dragged (one that could end on them): the
 * rule `shownInputs.ts` keeps for inputs, for outputs. A `keys.in`'s rows:
 * its card stays as short as it was until a row is wired.
 */
export const OUTPUTS_WHEN_WIRED: Readonly<Record<string, readonly string[]>> = {
    'keys.in': ROW_OUTPUTS,
};

/** Whether an output of a kind shows on the card with no wire on it and none being dragged. */
export function outputShownAtRest(kind: string | undefined, output: string): boolean {
    return !(kind && Object.hasOwn(OUTPUTS_WHEN_WIRED, kind) && OUTPUTS_WHEN_WIRED[kind].includes(output));
}

/** How many outputs of a kind a fresh node hides: the mapped ones of a `midi.in`, a `keys.in`'s rows. */
export function hiddenOutputCount(kind: { id: string; out: readonly { name: string }[] }): number {
    if (kind.id === 'midi.in') return kind.out.filter((port) => MAPPED.has(port.name)).length;
    return kind.out.filter((port) => !outputShownAtRest(kind.id, port.name)).length;
}

/**
 * Whether a device name is one a `midi.in` whose `name` is `want` may hear: the
 * whole name or a part of it, case aside (the engine takes the whole name
 * first when two match).
 */
export function nameMatches(want: string, device: string): boolean {
    const part = want.trim().toLowerCase();
    return part !== '' && device.trim().toLowerCase().includes(part);
}
