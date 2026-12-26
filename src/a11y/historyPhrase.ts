/**
 * What just happened, in words — the missing half of every verb in this app.
 *
 * `HistoryEntry.label` is written by every gesture and, measured, was rendered
 * NOWHERE (HEURISTIC-AUDIT HA-09): the Undo button said only "Undo (Ctrl+Z)",
 * and one press after a failed port drag removed ten cables and a whole rig with
 * no name, no warning and no announcement. HA-07 is the same hole from the other
 * side — no user-facing verb produced a visible confirmation at all.
 *
 * A label alone is not enough: the patch's edits are labelled by the kind of
 * edit ("Delete", "Connect"), and what was deleted or connected is in the
 * verbs, the engine's own lines. So those are phrased from the lines, and the
 * song's and the library's from the label.
 *
 * Deliberately NOT in a store: this is presentation, read by the topbar title
 * and the live region only. Pure and synchronous, so it is testable as itself.
 */

import type { EditVerb, HistoryEntry } from '../store/historyStore';

/**
 * The two shapes a phrase is needed in.
 *
 * `name` is the IMPERATIVE, the way a menu names a command — it is what reads
 * correctly after the words "Undo" and "Redo" ("Undo Add Sampler"). `done` is
 * the PAST, which is what an announcement of a completed action has to be
 * ("Added Sampler"). One derivation, two grammatical faces; picking one and
 * bending it at the call site is how you end up with "Undo Added Sampler".
 */
interface HistoryPhrase {
    name: string;
    done: string;
}

/** Labels the stores write when they have nothing specific to say. */
const GENERIC_LABELS = new Set(['Edit', '']);

/**
 * Imperative -> past, for the leading word of a label.
 *
 * Every label written in this codebase is an imperative phrase ("Install beat
 * rig", "Delete selection", "Paste nodes", "Move cable"), which is the
 * right grammar for a menu and the wrong one for an announcement. One small
 * table beats a stemmer: these are OUR strings, there are a dozen of them, and a
 * word that is not in the table is simply left alone rather than mangled.
 */
const PAST_TENSE: Record<string, string> = {
    add: 'Added',
    close: 'Closed',
    connect: 'Connected',
    delete: 'Deleted',
    disconnect: 'Disconnected',
    duplicate: 'Duplicated',
    edit: 'Edited',
    drop: 'Dropped',
    install: 'Installed',
    keep: 'Kept',
    bring: 'Brought',
    take: 'Took',
    load: 'Loaded',
    move: 'Moved',
    paste: 'Pasted',
    reconnect: 'Reconnected',
    remove: 'Removed',
    rename: 'Renamed',
    split: 'Split',
    trim: 'Trimmed',
    // The core's labels (`coreGraph.ts`).
    bind: 'Bound',
    change: 'Changed',
    group: 'Grouped',
    insert: 'Inserted',
    set: 'Set',
    switch: 'Switched',
    ungroup: 'Ungrouped',
};

/**
 * A label that is really a MACHINE word — a verb `kind` that leaked into the UI.
 *
 * `arrangementStore` records `verbs.length === 1 ? verbs[0].kind : 'Edit timeline'`,
 * so a single-verb timeline edit is titled `addClip`, `moveClip` — or, when the
 * gesture wrapped itself, the bare word **`compound`**, which the UX-1B gate saw
 * the topbar render as "Undo compound". That store is another lane's file and
 * this is presentation anyway: a machine word is detected here (one lowercase
 * token, no spaces) and turned back into English.
 */
function isMachineLabel(label: string): boolean {
    return /^[a-z][A-Za-z0-9]*$/.test(label);
}

/** `addClip` -> `Add clip`; `removeTracks` -> `Remove tracks`. */
function humaniseKind(kind: string): string {
    const words = kind.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Install beat rig" -> "Installed beat rig"; unknown verbs pass through. */
export function toPast(name: string): string {
    const [first, ...rest] = name.split(' ');
    const past = PAST_TENSE[first.toLowerCase()];
    return past ? [past, ...rest].join(' ') : name;
}

/**
 * The English name for an entry whose label is a machine word.
 *
 * `compound` says nothing at all, so it is resolved to the FIRST verb inside it
 * — a compound entry must phrase as its label or its first verb, never as the
 * word "compound".
 */
function nameFromMachineLabel(entry: HistoryEntry, label: string): string {
    if (label !== 'compound') return humaniseKind(label);
    for (const item of entry.verbs) {
        if (item.domain !== 'arrangement') continue;
        const verb = item.verb as { kind: string; verbs?: Array<{ kind: string }> };
        const inner = verb.kind === 'compound' ? verb.verbs?.[0]?.kind : verb.kind;
        if (inner && inner !== 'compound') return humaniseKind(inner);
    }
    return 'Edit timeline';
}

function titleCase(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
}

/** The core's labels that say no more than its lines do. */
const CORE_GENERIC = new Set(['Edit patch', 'Delete', 'Connect', 'Disconnect', 'Move', 'Set value', 'Set input', ...GENERIC_LABELS]);

/** `audio.sine` -> `Sine`, `ctl.step_seq` -> `Step seq`: the last word of a kind, for a node no card names any more. */
function kindWords(kind: string): string {
    const last = kind.split('.').pop() ?? kind;
    return titleCase(last.replace(/[-_]+/g, ' '));
}

/**
 * The phrase for an edit on the core (Y1). Its verbs are the engine's own
 * lines (`node`, `del`, `wire`, `unwire`, `set`, `layout node ...`, each
 * maybe `inside <kind> ...`), and so are its inverse's: a deleted node is
 * named from the `node` line that would bring it back.
 */
function describeCoreEntry(entry: HistoryEntry, lookupNodeName: (nodeId: string) => string | undefined): HistoryPhrase {
    // Each line keeps its scope: `inside <kind> set osc.freq 220` is the
    // node `osc` inside a group, not the patch's own `osc`.
    type Line = { scope: string; text: string };
    const lines = (verbs: readonly EditVerb[]): Line[] =>
        verbs.flatMap((v) => (v.domain === 'core' ? v.verb.lines : [])).map((line) => {
            const inside = /^inside (\S+) (.*)$/.exec(line);
            return inside ? { scope: inside[1]!, text: inside[2]! } : { scope: '', text: line };
        });
    const done = lines(entry.verbs);
    const undo = lines(entry.inverse);
    const at = (scope: string, id: string) => `${scope} ${id}`;
    const kinds = new Map<string, string>();
    for (const line of [...done, ...undo]) {
        const made = /^node (\S+) (\S+)/.exec(line.text);
        if (made) kinds.set(at(line.scope, made[1]!), made[2]!);
    }
    // The card lookup knows the patch's own ids; a node inside a group is
    // named by its kind, never by a root node that shares its local id.
    const named = (id: string, scope = '') => {
        const kind = kinds.get(at(scope, id));
        return (scope ? undefined : lookupNodeName(id)) ?? (kind ? kindWords(kind) : id);
    };
    type Hit = RegExpExecArray & { scope: string };
    const word = (re: RegExp): Hit[] =>
        done.flatMap((line) => {
            const m = re.exec(line.text);
            return m ? [Object.assign(m, { scope: line.scope })] : [];
        });
    const adds = word(/^node (\S+) /);
    const dels = word(/^del (\S+)/);
    const wires = word(/^wire (\S+)\.\S+ -> (\S+)\.\S+/);
    const unwires = word(/^unwire /);
    const sets = word(/^set (\S+)\.(\S+) /);
    const moves = word(/^layout node (\S+) place /);
    // `Insert audio.delay`, `Add clap.org.x.gain`: a kind's id said as words.
    const label = CORE_GENERIC.has(entry.label) ? null : entry.label.replace(/^(Add|Insert) (\S+\.\S+)$/, (_, verb: string, kind: string) => `${verb} ${kindWords(kind)}`);
    const nodes = (n: number) => `${n} ${n === 1 ? 'node' : 'nodes'}`;

    if (adds.length === 1 && dels.length === 0) {
        const name = named(adds[0]![1]!, adds[0]!.scope);
        const wired = wires.length > 0 ? ', wired' : '';
        // "Insert Delay" and "Group" say more than "Add".
        if (label && !label.startsWith('Add ')) return { name: label, done: toPast(label) };
        return { name: `Add ${name}`, done: `Added ${name}${wired}` };
    }
    if (label) return { name: label, done: toPast(label) };
    if (adds.length > 1 && dels.length === 0) return { name: `Add ${nodes(adds.length)}`, done: `Added ${nodes(adds.length)}` };
    if (dels.length === 1 && adds.length === 0) {
        const name = named(dels[0]![1]!, dels[0]!.scope);
        return { name: `Delete ${name}`, done: `Deleted ${name}` };
    }
    if (dels.length > 1 && adds.length === 0) return { name: `Delete ${nodes(dels.length)}`, done: `Deleted ${nodes(dels.length)}` };
    if (wires.length === 1 && adds.length === 0 && dels.length === 0) {
        const from = named(wires[0]![1]!, wires[0]!.scope);
        const to = named(wires[0]![2]!, wires[0]!.scope);
        return { name: `Connect ${from} to ${to}`, done: `Connected ${from} to ${to}` };
    }
    if (unwires.length >= 1 && wires.length === 0 && adds.length === 0 && dels.length === 0) {
        const cables = unwires.length === 1 ? 'cable' : `${unwires.length} cables`;
        return { name: `Disconnect ${cables}`, done: `Disconnected ${cables}` };
    }
    const setNodes = new Set(sets.map((m) => at(m.scope, m[1]!)));
    if (sets.length >= 1 && setNodes.size === 1 && adds.length === 0 && dels.length === 0 && wires.length === 0 && unwires.length === 0) {
        const ports = new Set(sets.map((m) => m[2]!));
        const what = `${named(sets[0]![1]!, sets[0]!.scope)}${ports.size === 1 ? ` ${[...ports][0]!.replace(/_/g, ' ')}` : ''}`;
        return { name: `Change ${what}`, done: `Changed ${what}` };
    }
    if (moves.length > 0 && done.every((line) => line.text.startsWith('layout '))) {
        const ids = new Set(moves.map((m) => at(m.scope, m[1]!)));
        const cards = ids.size === 1 ? named(moves[0]![1]!, moves[0]!.scope) : nodes(ids.size);
        return { name: `Move ${cards}`, done: `Moved ${cards}` };
    }
    if (entry.label === 'Edit patch' || !entry.label) return { name: 'Edit patch', done: 'Edited the patch' };
    return { name: entry.label, done: toPast(entry.label) };
}

/**
 * The phrase for one history entry.
 *
 * `lookupNodeName` resolves a node id to the words printed on its card (the
 * caller owns that — it is the registry's business, not history's).
 */
export function describeHistoryEntry(
    entry: HistoryEntry,
    lookupNodeName: (nodeId: string) => string | undefined,
): HistoryPhrase {
    if (entry.verbs.some((v) => v.domain === 'core')) return describeCoreEntry(entry, lookupNodeName);
    if (GENERIC_LABELS.has(entry.label)) return { name: 'Edit', done: 'Edited' };
    const name = isMachineLabel(entry.label) ? nameFromMachineLabel(entry, entry.label) : entry.label;
    return { name, done: toPast(name) };
}
