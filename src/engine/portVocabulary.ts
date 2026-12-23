/**
 * The one place the generic signal ports are named — and the one place their
 * retired spellings are listed.
 *
 * **The vocabulary.** A generic signal port is called `In` or `Out`. It used to be
 * called three different things on cards visible at the same time — `IN`/`AUDIO`
 * on Instrument, `AUDIO IN`/`AUDIO OUT` on Effect and Speaker, `INPUT`/`AUDIO` on
 * the Sampler — and the word "audio" was carrying information the SOCKET already
 * carries: colour is the type legend (teal audio, grey control, violet universal;
 * AGENTS.md's port law). A label repeating it is redundant at 9.5px and, at three
 * spellings, actively misleading. `In`/`Out` is the tersest pair that stays true.
 *
 * A port with a real name of its own — `Keys`, `Pedal`, `Sample`, `Row 1`,
 * `Pitch Bend` — keeps it. Only the generic pair is governed here. Accessible
 * names stay verbose ("Audio output"): the label is for the eye, the aria string
 * is for the ear.
 *
 * **Why one module.** The rename has to reach three seams that would otherwise
 * each carry their own list:
 *
 *  1. `registry.ts` / `nodeStandards.ts` / `dynamicRegistry.ts` — what a NEW node
 *     is born with (built-in, hosted VST3/AU/CLAP, AI-authored);
 *  2. `nodeInternals.ts` / `portSync.ts` — what a CONTAINER card derives from its
 *     internal children (this is where the Sampler's `Input`/`Audio` came from,
 *     and why renaming the registry alone left the screen unchanged);
 *  3. `graphStore.migrateNodePorts` — what a SAVED project comes back as, and
 *     `song/spec.ts` `migrateSpecPortNames` — what a SAVED song's own graph
 *     (wired by port NAME) comes back as, at `readArrangement`.
 */

/**
 * The four port ids that are the generic pair.
 *
 * The rename is keyed on the ID, not on the name alone: a port a player typed
 * "Output" into by hand on a panel node is THEIR word, and renaming it would be
 * this system overwriting a person.
 */
export const GENERIC_PORT_IDS: ReadonlySet<string> = new Set(['audio-in', 'audio-out', 'in', 'out']);

/**
 * Retired spelling → current name, **per direction**.
 *
 * Direction matters and the first version of this map ignored it, which was a real
 * bug rather than a tidiness point: `'Audio'` means `Out` on a node's audio output
 * but `In` on the receiving side of an `output-panel`, and `nodeInternals` produces
 * exactly the pair `{ id: 'audio-out', name: 'Audio', direction: 'input' }`. A
 * direction-blind map migrated that saved port to `Out` — the wrong word, on a real
 * shape that exists in this tree.
 */
const RETIRED_BY_DIRECTION: Readonly<Record<'input' | 'output', ReadonlyMap<string, string>>> = {
    input: new Map([
        ['Audio In', 'In'],
        ['Audio', 'In'],
        ['Input', 'In'],
        ['In', 'In'],
    ]),
    output: new Map([
        ['Audio Out', 'Out'],
        ['Audio', 'Out'],
        ['Output', 'Out'],
        ['Out', 'Out'],
    ]),
};

/**
 * The current name for a generic port, given what a saved project
 * called it. Returns `undefined` when the name is not a governed spelling — the
 * caller then keeps whatever it already had.
 */
export function currentPortName(
    portId: string,
    portName: string,
    direction: 'input' | 'output',
): string | undefined {
    if (!GENERIC_PORT_IDS.has(portId)) return undefined;
    return RETIRED_BY_DIRECTION[direction].get(portName);
}
