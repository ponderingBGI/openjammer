/**
 * Inputs a core node's card shows as sockets only while they are of use, by
 * kind: what `shownOutputs` (`coreControllers.ts`) does for a `midi.in`'s
 * mapped outputs and `pluginFaceParams` for a plugin's parameters, for the
 * inputs of a built-in kind whose number of useful inputs follows what the
 * engine says (a looper's mute of a layer it does not have) or what the node
 * holds (a sampler's next zone, once the one before it has a sample).
 *
 * The rule only says what a kind would hide. The card always shows an input
 * a wire feeds, and every input while a wire is being dragged, so a
 * controller can be wired to one that is about to be of use
 * (`NodeWrapper.tsx`). A hidden input is still the kind's: it can be set,
 * and the live panel may draw it as a control of its own.
 */

import { useCallback, useSyncExternalStore } from 'react';
import { useCoreRuntime } from './coreRuntime';
import { LOOPER_LAYERS, looperMute } from './liveFaces';

/** Reads an output of the served patch (`node.port`), as the engine last said it. */
export type ReadValue = (ref: string) => string | undefined;

/** The constants of a node as its card holds them (the projection's `data`: each input by its name). */
export type NodeConstants = Readonly<Record<string, unknown>>;

/** When a kind shows its inputs. */
export interface InputRule {
    /** The outputs the rule reads, for a node. */
    watch: (node: string) => readonly string[];
    /** Whether an input is of use now. */
    shows: (input: string, node: string, read: ReadValue, data: NodeConstants) => boolean;
    /** The inputs a node that has said nothing yet hides. */
    hiddenAtFirst: readonly string[];
}

const SAMPLER_INPUTS: ReadonlyMap<string, number> = new Map(Array.from({ length: 8 }, (_, i) => [[`zone${i + 1}`, i + 1], [`root${i + 1}`, i + 1]] as const).flat());

const LOOPER_MUTES = new Map(Array.from({ length: LOOPER_LAYERS }, (_, i) => [looperMute(i + 1), i + 1]));

/** The rules, by kind id. A kind not listed shows every input. */
export const INPUT_RULES: Readonly<Record<string, InputRule>> = {
    // A mute shows once its layer exists: no layers, no mute sockets.
    'audio.looper': {
        watch: (node) => [`${node}.layers`],
        shows: (input, node, read) => {
            const layer = LOOPER_MUTES.get(input);
            return layer === undefined || layer <= Number(read(`${node}.layers`) ?? 0);
        },
        hiddenAtFirst: [...LOOPER_MUTES.keys()],
    },
    // A zone's sample and root show once the zone before it holds a sample, or
    // this one holds something: a fresh sampler shows zone 1 alone.
    'audio.sampler': {
        watch: () => [],
        shows: (input, _node, _read, data) => {
            const zone = SAMPLER_INPUTS.get(input);
            if (zone === undefined || zone === 1) return true;
            const holds = (n: number) => Boolean(data[`zone${n}`]) || Number(data[`root${n}`] ?? -1) >= 0;
            return holds(zone - 1) || holds(zone);
        },
        hiddenAtFirst: [...SAMPLER_INPUTS].filter(([, zone]) => zone > 1).map(([input]) => input),
    },
};

/** How many inputs a fresh node of a kind hides, for the page's own layout to size its card. */
export function hiddenInputCount(kind: string): number {
    return INPUT_RULES[kind]?.hiddenAtFirst.length ?? 0;
}

/** Whether a fresh node of a kind hides an input. */
export function hiddenAtFirst(kind: string, input: string): boolean {
    return INPUT_RULES[kind]?.hiddenAtFirst.includes(input) ?? false;
}

/** Whether an input of a node of a kind is of use now, by its kind's rule. */
export function inputShown(kind: string | undefined, node: string, input: string, read: ReadValue, data: NodeConstants = {}): boolean {
    const rule = kind ? INPUT_RULES[kind] : undefined;
    return rule ? rule.shows(input, node, read, data) : true;
}

const NOTHING: readonly string[] = [];
const NO_DATA: NodeConstants = {};

/**
 * A node's rule as a predicate that renders again when what it reads
 * changes. A kind with no rule watches nothing and shows every input.
 */
export function useInputShown(kind: string | undefined, node: string, data: NodeConstants = NO_DATA): (input: string) => boolean {
    const hub = useCoreRuntime((state) => state.hub);
    const rule = kind ? INPUT_RULES[kind] : undefined;
    const refs = (rule?.watch(node) ?? NOTHING).join(' ');
    const subscribe = useCallback((changed: () => void) => {
        if (!hub || !refs) return () => {};
        const offs = refs.split(' ').map((ref) => hub.subscribe(ref, changed));
        return () => offs.forEach((off) => off());
    }, [hub, refs]);
    const snapshot = useSyncExternalStore(subscribe, () => (hub && refs ? refs.split(' ').map((ref) => hub.get(ref) ?? '').join('\u0000') : ''));
    const read = useCallback<ReadValue>((ref) => hub?.get(ref), [hub]);
    // `snapshot` is what the rule reads: a new one is a new predicate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return useCallback((input: string) => inputShown(kind, node, input, read, data), [kind, node, read, data, snapshot]);
}
