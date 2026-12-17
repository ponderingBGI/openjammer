/**
 * Inputs a core node's card shows as sockets only while they are of use, by
 * kind: what `shownOutputs` (`coreControllers.ts`) does for a `midi.in`'s
 * mapped outputs and `pluginFaceParams` for a plugin's parameters, for the
 * inputs of a built-in kind whose number of useful inputs follows what the
 * engine says (a looper's mute of a layer it does not have), or whose card
 * sets them itself (a sampler's zones, a voice's envelope): there a socket
 * is only a way to wire one.
 *
 * The rule only says what a kind would hide. The card always shows an input
 * a wire feeds, and every input while a wire is being dragged, so a
 * controller can be wired to one that is about to be of use
 * (`NodeWrapper.tsx`). A hidden input is still the kind's: it can be set,
 * and the live panel may draw it as a control of its own.
 *
 * Outputs have the same rule in `coreControllers.ts` (`OUTPUTS_WHEN_WIRED`):
 * a `keys.in`'s rows show once wired, or while a wire from an input is
 * dragged.
 */

import { useCallback, useSyncExternalStore } from 'react';
import { useCoreRuntime } from './coreRuntime';
import { LOOPER_LAYERS, looperMute } from './liveFaces';
import { generatorOf, generatorShowsInput } from './corePictures';
import type { Kind } from './protocol';

/** Reads an output of the served patch (`node.port`), as the engine last said it. */
export type ReadValue = (ref: string) => string | undefined;

/** When a kind shows its inputs. */
export interface InputRule {
    /** The outputs the rule reads, for a node. */
    watch: (node: string) => readonly string[];
    /** Whether an input is of use now. */
    shows: (input: string, node: string, read: ReadValue) => boolean;
    /** The inputs a node that has said nothing yet hides. */
    hiddenAtFirst: readonly string[];
}

/**
 * A rule for a card whose panel and dials set the inputs: their sockets show
 * only when wired, or while a wire is dragged (`NodeWrapper.tsx`), and those
 * in `keep` always. An input the kind gains later shows.
 */
function setOnTheCard(inputs: readonly string[], keep: readonly string[]): InputRule {
    const hidden = inputs.filter((input) => !keep.includes(input));
    return {
        watch: () => [],
        shows: (input) => !hidden.includes(input),
        hiddenAtFirst: hidden,
    };
}

const ENVELOPE = ['attack', 'decay', 'sustain', 'release'];
const PLAYING = ['pedal', 'bend', 'range', 'transpose', 'level'];
const ZONES = Array.from({ length: 8 }, (_, i) => [`zone${i + 1}`, `root${i + 1}`]).flat();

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
    // The Sampler card sets its zones, roots, gain and envelope, and the rest is in More: notes alone.
    'audio.sampler': setOnTheCard(['notes', ...ZONES, 'loop', 'loop_start', 'loop_end', ...ENVELOPE, ...PLAYING], ['notes']),
    // The picker sets the family, the dials the rest.
    'audio.voice': setOnTheCard(['notes', 'family', ...ENVELOPE, ...PLAYING], ['notes']),
    // The picker sets the bank and preset, the font's row its bytes, the dials the rest.
    'audio.soundfont': setOnTheCard(['notes', 'font', 'bank', 'preset', ...PLAYING], ['notes']),
    // Record and Stop fire start and stop, a dial sets the seconds; the gate is there to be wired.
    'audio.recorder': setOnTheCard(['audio', 'start', 'stop', 'gate', 'seconds'], ['audio']),
    // Its channel is a dial on the card.
    'audio.in': setOnTheCard(['channel'], []),
    // A Photo's file is dropped, pasted or chosen on its picture.
    'picture.file': setOnTheCard(['file'], []),
};

/**
 * The rule of a kind that makes pictures from words (`corePictures.ts`), by
 * its ports rather than its name: the Picture card sets the words, the shape
 * and the take, and keeps the rest under More, so only the reference
 * pictures show as sockets (to be wired, and next dropped on).
 */
function generatorRule(spec: Kind): InputRule | undefined {
    const generator = generatorOf(spec);
    if (!generator) return undefined;
    return {
        watch: () => [],
        shows: (input) => generatorShowsInput(generator, input),
        hiddenAtFirst: spec.in.filter((port) => !generatorShowsInput(generator, port.name)).map((port) => port.name),
    };
}

/** A kind's rule: by its id, else by its ports (a generator), else none. */
function ruleOf(kind: string | undefined, spec?: Kind): InputRule | undefined {
    return (kind ? INPUT_RULES[kind] : undefined) ?? (spec && spec.id === kind ? generatorRule(spec) : undefined);
}

/**
 * How many inputs a fresh node of a kind hides, for the page's own layout to
 * size its card: none of the `wired` ones, since a wired input always shows.
 */
export function hiddenInputCount(kind: string, wired: Iterable<string> = [], spec?: Kind): number {
    const hidden = ruleOf(kind, spec)?.hiddenAtFirst ?? [];
    const shown = new Set(wired);
    return hidden.filter((input) => !shown.has(input)).length;
}

/** Whether an input of a node of a kind is of use now, by its kind's rule. */
export function inputShown(kind: string | undefined, node: string, input: string, read: ReadValue, spec?: Kind): boolean {
    const rule = ruleOf(kind, spec);
    return rule ? rule.shows(input, node, read) : true;
}

const NOTHING: readonly string[] = [];

/**
 * A node's rule as a predicate that renders again when what it reads
 * changes. A kind with no rule watches nothing and shows every input.
 */
export function useInputShown(kind: string | undefined, node: string, spec?: Kind): (input: string) => boolean {
    const hub = useCoreRuntime((state) => state.hub);
    const rule = ruleOf(kind, spec);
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
    return useCallback((input: string) => inputShown(kind, node, input, read, spec), [kind, node, read, snapshot, spec]);
}
