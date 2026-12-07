/**
 * Undo on a shared engine. Each page keeps its own history, made of the op
 * lines it asked for and the `undo` lines the engine answered. Several pages
 * (and agents, and a person editing the file) can edit one patch, so by the
 * time a person presses Ctrl+Z here, something they did may have been changed
 * elsewhere: a value set again, a wire put into the node they added, a node
 * moved. Taking their own edit back then would quietly throw away the other's.
 *
 * So an undo (and a redo) is guarded: as each line of an edit is answered,
 * and of an undo or redo, what the things it touches hold is noted, and the
 * step is asked for only while those things still hold exactly that.
 * Otherwise it is refused, said, and the history stays where it is, so the
 * other's work stays. A thing set to something else and back again holds what
 * it held, and does not stop it.
 *
 * Noted line by line, the moment the engine answers it, so that what another
 * page does between two lines of one edit, or while a drag is held, is never
 * taken for this page's own (see {@link noteTaken}).
 *
 * What an edit touches, by the line:
 * - a node added, deleted or swapped (`node`, `del`, `kind`): the whole node,
 *   its values and every wire into or out of it;
 * - a value (`set`, `unset`): that input's constant, and the node's kind;
 * - a wire (`wire`, `unwire`): what that input listens to;
 * - each of these on the layout (`layout ...`) or inside a kind
 *   (`inside <kind> ...`) on that document;
 * - a group made or taken apart: the nodes named, and for a group made, the
 *   patch inside its kind, which another page may edit while it is there;
 * - a port of a kind made of a patch, added, changed or taken away
 *   (`inside <kind> in|out|remove ...`): that port as the kinds say it.
 *
 * The kinds and the inside of a new group are read later than the answer
 * that changed them, so what they hold then is not yet the edit's. For them a
 * count of what the engine told of that kind stands in until they are read:
 * read with nothing more told, what they hold is what the edit left;
 * anything told between says that someone else changed them.
 */

import type { CoreDoc, Kind } from './protocol';
import { parseOp, splitRef } from './protocol';

/** The documents a guard reads: the patch, its layout, the insides of kinds read so far and the kinds. */
export interface GuardModel {
    patch: CoreDoc;
    layout: CoreDoc;
    insides: ReadonlyMap<string, { patch: CoreDoc; layout: CoreDoc }>;
    kinds: ReadonlyMap<string, Kind>;
    /** When something was last told of `inside <kind>` or `ports <kind>` (`CoreSession.toldOf`). */
    told(what: string): number;
    /** Up to what `told` the inside or the kinds held now show it, or undefined when not read (`CoreSession.readUpTo`). */
    readUpTo(what: string): number | undefined;
}

const SEP = '\u0000';
const TOLD = 'told:';
/** Noted for a thing someone else changed before it could be read: it never holds this. */
const CHANGED = '\u0001changed';

interface Parsed {
    scope: string;
    doc: string;
    /** What the line touches, as keys. */
    keys: string[];
    /** The nodes it names, on its document. */
    named: string[];
    /** The nodes it adds, deletes or swaps: their values and wires change with them. */
    whole: string[];
}

function parseLine(line: string): Parsed | null {
    let rest = line.trim();
    let scope = '';
    const inside = /^inside (\S+) (.*)$/.exec(rest);
    if (inside) {
        scope = inside[1]!;
        rest = inside[2]!;
        const port = /^(?:remove )?(in|out) (\S+)/.exec(rest);
        if (port) return { scope, doc: 'kind', keys: [key(scope, 'kind', 'port', `${port[1]} ${port[2]}`)], named: [], whole: [] };
    }
    let doc = 'patch';
    if (rest.startsWith('layout ')) {
        doc = 'layout';
        rest = rest.slice('layout '.length);
    }
    const group = /^group (\S+) (.+)$/.exec(rest);
    const ungroup = /^ungroup (\S+)$/.exec(rest);
    if (group || ungroup) {
        const ids = (group ? group[2]! : ungroup![1]!).split(' ').filter(Boolean);
        const keys = ids.map((id) => key(scope, doc, 'node', id));
        // The kind is the same kind wherever the group is made.
        if (group) keys.push(key(group[1]!, 'kind', 'inside', '*'));
        return { scope, doc, keys, named: ids, whole: ids };
    }
    let op;
    try {
        op = parseOp(rest);
    } catch {
        op = null;
    }
    if (!op) return null;
    switch (op.op) {
        case 'node':
        case 'del':
        case 'kind':
            return { scope, doc, keys: [key(scope, doc, 'node', op.id)], named: [op.id], whole: [op.id] };
        case 'set':
        case 'unset':
            return { scope, doc, keys: [key(scope, doc, 'set', op.ref)], named: [nodeOf(op.ref)], whole: [] };
        case 'wire':
            return { scope, doc, keys: [key(scope, doc, 'wire', op.to)], named: [nodeOf(op.from), nodeOf(op.to)], whole: [] };
        case 'unwire':
            return { scope, doc, keys: [key(scope, doc, 'wire', op.to)], named: [nodeOf(op.to)], whole: [] };
    }
    return null;
}

/** The things the lines of an edit touch, as keys. */
export function touchedBy(lines: readonly string[]): Set<string> {
    const keys = new Set<string>();
    for (const line of lines) for (const thing of parseLine(line)?.keys ?? []) keys.add(thing);
    return keys;
}

function key(scope: string, doc: string, what: string, name: string): string {
    return [scope, doc, what, name].join(SEP);
}

/** What one thing holds now, written so that two of them compare. `?` when it cannot be read here. */
export function holds(model: GuardModel, thing: string): string {
    const [scope, doc, what, name] = thing.split(SEP) as [string, string, string, string?];
    if (doc === 'kind') return holdsOfKind(model, scope, what, name ?? '');
    const docs = scope ? model.insides.get(scope) : model;
    if (!docs || name === undefined) return '?';
    const d = doc === 'layout' ? docs.layout : docs.patch;
    if (what === 'node') {
        const node = d.nodes.get(name);
        const wires = [...d.wires]
            .filter(([to, from]) => nodeOf(to) === name || nodeOf(from) === name)
            .map(([to, from]) => `${from}>${to}`)
            .sort();
        if (!node) return wires.length ? `-|${wires.join(' ')}` : '-';
        const sets = [...node.sets].map(([port, value]) => `${port}=${value}`).sort();
        return `${node.kind}|${sets.join(' ')}|${wires.join(' ')}`;
    }
    const at = nodeOf(name);
    const node = d.nodes.get(at);
    if (what === 'set') {
        const port = name.slice(at.length + 1);
        return node ? `${node.kind}|${node.sets.get(port) ?? ''}` : '-';
    }
    return `${node ? node.kind : '-'}|${d.wires.get(name) ?? ''}`;
}

/** The inside of a kind, or one of its ports: what they hold once read up to now, else how much was told of them. */
function holdsOfKind(model: GuardModel, kind: string, what: string, name: string): string {
    const told = what === 'inside' ? `inside ${kind}` : `ports ${kind}`;
    const now = model.told(told);
    if (model.readUpTo(told) !== now) return `${TOLD}${now}`;
    return readOfKind(model, kind, what, name) ?? `${TOLD}${now}`;
}

/** What the inside or the kinds held now say of the thing, however long ago they were read; null when not read. */
function readOfKind(model: GuardModel, kind: string, what: string, name: string): string | null {
    if (what === 'inside') {
        const inside = model.insides.get(kind);
        return inside ? `is:${docText(inside.patch)}` : null;
    }
    const [side, port] = name.split(' ') as ['in' | 'out', string];
    const found = model.kinds.get(kind)?.[side]?.find((p) => p.name === port);
    return `is:${found ? JSON.stringify(found) : '-'}`;
}

function docText(doc: CoreDoc): string {
    const nodes = [...doc.nodes].map(([id, node]) => `${id} ${node.kind} ${[...node.sets].map(([port, value]) => `${port}=${value}`).sort().join(' ')}`).sort();
    const wires = [...doc.wires].map(([to, from]) => `${from}>${to}`).sort();
    return [...nodes, ...wires].join('\n');
}

function nodeOf(ref: string): string {
    try {
        return splitRef(ref)[0];
    } catch {
        return ref;
    }
}

/** What each thing holds now. */
export function noteHolds(model: GuardModel, things: Iterable<string>): Map<string, string> {
    const noted = new Map<string, string>();
    for (const thing of things) noted.set(thing, holds(model, thing));
    return noted;
}

/**
 * One line of this page's taken by the engine, noted into what its step
 * expects, the moment the answer is heard (the patch holds that line then,
 * and nothing told after it). What the line touches is noted; what was noted
 * for an earlier line is noted again only where this line changes it too: the
 * node it names (its values and wires are part of it), and the values and
 * wires of a node it adds, deletes or swaps. So another page's change between
 * two lines stays a change, unless a later line of this page's touches it.
 */
export function noteTaken(model: GuardModel, noted: Map<string, string>, line: string, undo: readonly string[]): void {
    const again = new Set<string>();
    const named = new Set<string>();
    const whole = new Set<string>();
    for (const one of [line, ...undo]) {
        const parsed = parseLine(one);
        if (!parsed) continue;
        for (const thing of parsed.keys) again.add(thing);
        for (const id of parsed.named) named.add([parsed.scope, parsed.doc, id].join(SEP));
        for (const id of parsed.whole) whole.add([parsed.scope, parsed.doc, id].join(SEP));
    }
    for (const thing of noted.keys()) {
        const [scope, doc, what, name] = thing.split(SEP) as [string, string, string, string];
        if (what === 'node' && named.has([scope, doc, name].join(SEP))) again.add(thing);
        if ((what === 'set' || what === 'wire') && whole.has([scope, doc, nodeOf(name)].join(SEP))) again.add(thing);
    }
    for (const thing of again) noted.set(thing, holds(model, thing));
}

/** Whether anything noted waits for the kinds or an inside to be read. */
export function unsettled(noted: ReadonlyMap<string, string>): boolean {
    for (const was of noted.values()) if (was.startsWith(TOLD)) return true;
    return false;
}

/**
 * What was noted by a count, put as what it holds once it is read: read
 * with nothing more told since, what is read is what was left; read after
 * more was told, someone else changed it. Answers whether any still waits.
 */
export function settle(model: GuardModel, noted: Map<string, string>): boolean {
    let waiting = false;
    for (const [thing, was] of noted) {
        if (!was.startsWith(TOLD)) continue;
        const [scope, , what, name] = thing.split(SEP) as [string, string, string, string?];
        const told = what === 'inside' ? `inside ${scope}` : `ports ${scope}`;
        const at = model.readUpTo(told);
        const then = Number(was.slice(TOLD.length));
        if (at === undefined || at < then) {
            waiting = true;
            continue;
        }
        if (at > then) {
            noted.set(thing, CHANGED);
            continue;
        }
        // Read up to exactly then: what was read is what was left.
        const read = readOfKind(model, scope, what, name ?? '');
        if (read === null) waiting = true;
        else noted.set(thing, read);
    }
    return waiting;
}

/**
 * What must be read before it can be compared (`inside <kind>`, `ports
 * <kind>`): a kind or an inside more was told of since it was last read.
 */
export function unreadSince(model: GuardModel, noted: Map<string, string>): string[] {
    settle(model, noted);
    const reads = new Set<string>();
    for (const [thing, was] of noted) {
        const now = holds(model, thing);
        if (now.startsWith(TOLD) && now !== was && was !== CHANGED) {
            const [scope, , what] = thing.split(SEP) as [string, string, string];
            reads.add(what === 'inside' ? `inside ${scope}` : `ports ${scope}`);
        }
    }
    return [...reads];
}

/**
 * The first thing that no longer holds what was noted, or null when all do.
 * What cannot be read here, now or then, says nothing either way; nor does
 * a kind or an inside not read since more was told of it (see
 * {@link unreadSince}, to read it first).
 */
export function changedSince(model: GuardModel, noted: Map<string, string>): string | null {
    settle(model, noted);
    for (const [thing, was] of noted) {
        if (was === CHANGED) return thing;
        const now = holds(model, thing);
        if (now === '?' || was === '?') continue;
        if (now.startsWith(TOLD) && now !== was) continue;
        if (now !== was) return thing;
    }
    return null;
}

/** A thing, in the words a person reads. */
export function describeThing(thing: string): string {
    const [scope, doc, what, name] = thing.split(SEP) as [string, string, string, string?];
    if (doc === 'kind') {
        if (what === 'inside') return `what is inside ${scope}`;
        const [side, port] = (name ?? '').split(' ');
        return `the ${side === 'in' ? 'input' : 'output'} ${port} of ${scope}`;
    }
    const where = scope ? ` inside ${scope}` : '';
    if (doc === 'layout') return `where ${nodeOf(name ?? '')} is${where}`;
    if (what === 'node') return `${name}${where}`;
    if (what === 'set') return `${name}${where}`;
    return `the wire into ${name}${where}`;
}
