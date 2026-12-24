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
 * Noted line by line, the moment the engine answers it, and part by part: a
 * later line of the same edit notes again only the parts it writes (a value,
 * a wire, a node's kind), never what another page put on the same node
 * between two answers (see {@link noteTaken}).
 *
 * What an edit touches, by the line:
 * - a node added, deleted or swapped (`node`, `del`, `kind`): the whole node,
 *   its kind, its values and every wire into or out of it;
 * - a value (`set`, `unset`): that input's constant, and the node's kind;
 * - a wire (`wire`, `unwire`): what that input listens to;
 * - each of these on the layout (`layout ...`), on the song beside the patch
 *   (`song ...`, an import's) or inside a kind (`inside <kind> ...`) on that
 *   document;
 * - a group made or taken apart: the nodes named, and for a group made, the
 *   patch inside its kind, which another page may edit while it is there;
 * - a port of a kind made of a patch, added, changed or taken away
 *   (`inside <kind> in|out|remove ...`): that port as the kinds say it.
 *
 * The kinds and the inside of a new group are read later than the answer
 * that changed them, so what they hold then is not yet the edit's. For them
 * what the engine told of that kind is counted, all of it and what was not
 * this page's own asking (`CoreSession.toldOf`), and stands in until they are
 * read: read with nothing more told by anyone else, what is read is what the
 * edit left; anything told by someone else between is their change. When
 * they cannot be read again before an undo, the undo is refused.
 */

import type { CoreDoc, Kind } from './protocol';
import { aimOf, parseOp, splitRef } from './protocol';

/** How much was told of a kind's inside or ports: all of it, and what was not this page's own (`CoreSession.toldOf`). */
export interface Told {
    total: number;
    others: number;
}

/** The documents a guard reads: the patch, its layout, the insides of kinds read so far and the kinds. */
export interface GuardModel {
    patch: CoreDoc;
    layout: CoreDoc;
    /** The song beside the patch, as the session last read it; none when it was never read. */
    song?: CoreDoc;
    insides: ReadonlyMap<string, { patch: CoreDoc; layout: CoreDoc }>;
    kinds: ReadonlyMap<string, Kind>;
    /** How much was told of `inside <kind>` or `ports <kind>` (`CoreSession.toldOf`). */
    told(what: string): Told;
    /** How much of it the inside or the kinds held now show, or undefined when not read (`CoreSession.readUpTo`). */
    readUpTo(what: string): Told | undefined;
}

const SEP = '\u0000';
const TOLD = 'told:';
/** Noted for a thing someone else changed before it could be read: it never holds this. */
const CHANGED = '\u0001changed';

/*
 * A document in parts: `k:<node>` its kind, `s:<node>.<input>` a value,
 * `w:<node>.<input>` the output wired into that input.
 */
type Parts = Map<string, string>;

/** What one line (with the lines that undo it) writes on one document. */
interface Written {
    /** Parts written. */
    parts: Set<string>;
    /** Nodes written whole: their kind and every value. */
    whole: Set<string>;
}

interface Parsed {
    scope: string;
    doc: string;
    /** What the line touches, as keys. */
    keys: string[];
    written: Written;
    /** The output a wire line wires from: its node's parts hold that wire too. */
    from?: string;
}

function parseLine(line: string): Parsed | null {
    let rest = line.trim();
    let scope = '';
    const none = (): Written => ({ parts: new Set(), whole: new Set() });
    const inside = /^inside (\S+) (.*)$/.exec(rest);
    if (inside) {
        scope = inside[1]!;
        rest = inside[2]!;
        const port = /^(?:remove )?(in|out) (\S+)/.exec(rest);
        if (port) return { scope, doc: 'kind', keys: [key(scope, 'kind', 'port', `${port[1]} ${port[2]}`)], written: none() };
    }
    let doc = 'patch';
    const prefix = /^(layout|song) /.exec(rest);
    if (prefix && !(scope && prefix[1] === 'song')) {
        doc = prefix[1]!;
        rest = rest.slice(prefix[0].length);
    }
    const group = /^group (\S+) (.+)$/.exec(rest);
    const ungroup = /^ungroup (\S+)$/.exec(rest);
    if (group || ungroup) {
        const ids = (group ? group[2]! : ungroup![1]!).split(' ').filter(Boolean);
        const keys = ids.map((id) => key(scope, doc, 'node', id));
        // The kind is the same kind wherever the group is made.
        if (group) keys.push(key(group[1]!, 'kind', 'inside', '*'));
        return { scope, doc, keys, written: { parts: new Set(), whole: new Set(ids) } };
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
            return { scope, doc, keys: [key(scope, doc, 'node', op.id)], written: { parts: new Set(), whole: new Set([op.id]) } };
        case 'set':
        case 'unset':
            return { scope, doc, keys: [key(scope, doc, 'set', op.ref)], written: { parts: new Set([`s:${op.ref}`]), whole: new Set() } };
        case 'wire':
        case 'unwire':
            return { scope, doc, keys: [key(scope, doc, 'wire', op.to)], written: { parts: new Set([`w:${op.to}`]), whole: new Set() }, ...(op.op === 'wire' ? { from: op.from } : {}) };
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

/**
 * What an input holds, as a guard compares it. Where the knobs of a device
 * were last left goes into its `map` as they are turned (`coreDevices.ts`),
 * outside undo: that is no change a step has to stand back for.
 */
function heldIn(port: string, value: string): string {
    return port === 'map' ? value.replace(/~-?[\d.]+/g, '') : value;
}

/** A document's parts. */
function partsOf(doc: CoreDoc): Parts {
    const parts: Parts = new Map();
    for (const [id, node] of doc.nodes) {
        parts.set(`k:${id}`, node.kind);
        for (const [port, value] of node.sets) parts.set(`s:${id}.${port}`, heldIn(port, value));
    }
    for (const [to, from] of doc.wires) parts.set(`w:${to}`, from);
    return parts;
}

/** Whether a part is one of a node's: its kind, a value of it, or a wire into or out of it. */
function ofNode(part: string, value: string, id: string): boolean {
    if (part === `k:${id}`) return true;
    const ref = part.slice(2);
    if (part.startsWith('s:')) return nodeOf(ref) === id;
    return part.startsWith('w:') && (nodeOf(ref) === id || nodeOf(value) === id);
}

/** One node's parts (see {@link ofNode}), read from the node and the wires alone, not the whole document. */
function nodeParts(doc: CoreDoc, id: string): Parts {
    const parts: Parts = new Map();
    const node = doc.nodes.get(id);
    if (node) {
        parts.set(`k:${id}`, node.kind);
        for (const [port, value] of node.sets) parts.set(`s:${id}.${port}`, heldIn(port, value));
    }
    for (const [to, from] of doc.wires) if (nodeOf(to) === id || nodeOf(from) === id) parts.set(`w:${to}`, from);
    return parts;
}

function writeParts(parts: Parts): string {
    return [...parts].map(([part, value]) => `${part}=${value}`).sort().join('\n');
}

function readParts(text: string): Parts {
    const parts: Parts = new Map();
    for (const line of text.split('\n')) {
        const eq = line.indexOf('=');
        if (eq > 0) parts.set(line.slice(0, eq), line.slice(eq + 1));
    }
    return parts;
}

/** Whether a line wrote this part. */
function wrote(written: Written, part: string): boolean {
    if (written.parts.has(part)) return true;
    if (part.startsWith('k:')) return written.whole.has(part.slice(2));
    return part.startsWith('s:') && written.whole.has(nodeOf(part.slice(2)));
}

/**
 * Parts noted before, with those a line wrote put as they are now: what it
 * did not write stays as it was noted, whatever it holds now.
 */
function updateParts(noted: Parts, now: Parts, written: Written, within: (part: string, value: string) => boolean): Parts {
    const next: Parts = new Map([...noted].filter(([part]) => !wrote(written, part)));
    for (const [part, value] of now) if (wrote(written, part) && within(part, value)) next.set(part, value);
    return next;
}

/** What one thing holds now, written so that two of them compare. `?` when it cannot be read here. */
function holds(model: GuardModel, thing: string): string {
    const [scope, doc, what, name] = thing.split(SEP) as [string, string, string, string?];
    if (doc === 'kind') return holdsOfKind(model, scope, what, name ?? '');
    const d = docOf(model, scope, doc);
    if (!d || name === undefined) return '?';
    if (what === 'node') return writeParts(nodeParts(d, name)) || '-';
    const at = nodeOf(name);
    const node = d.nodes.get(at);
    if (what === 'set') {
        const port = name.slice(at.length + 1);
        return node ? `${node.kind}|${heldIn(port, node.sets.get(port) ?? '')}` : '-';
    }
    return `${node ? node.kind : '-'}|${d.wires.get(name) ?? ''}`;
}

function docOf(model: GuardModel, scope: string, doc: string): CoreDoc | null {
    if (doc === 'song') return scope ? null : model.song ?? null;
    const docs = scope ? model.insides.get(scope) : model;
    if (!docs) return null;
    return doc === 'layout' ? docs.layout : docs.patch;
}

function toldName(scope: string, what: string): string {
    return what === 'inside' ? `inside ${scope}` : `ports ${scope}`;
}

/** The inside of a kind, or one of its ports: what they hold when read up to now, else how much was told of them. */
function holdsOfKind(model: GuardModel, kind: string, what: string, name: string): string {
    const told = toldName(kind, what);
    const now = model.told(told);
    const read = model.readUpTo(told);
    if (!read || read.total !== now.total) return `${TOLD}${now.others}:${now.total}`;
    return readOfKind(model, kind, what, name) ?? `${TOLD}${now.others}:${now.total}`;
}

/** What the inside or the kinds held now say of the thing, however long ago they were read; null when not read. */
function readOfKind(model: GuardModel, kind: string, what: string, name: string): string | null {
    if (what === 'inside') {
        const inside = model.insides.get(kind);
        return inside ? `is:${writeParts(partsOf(inside.patch))}` : null;
    }
    const [side, port] = name.split(' ') as ['in' | 'out', string];
    const found = model.kinds.get(kind)?.[side]?.find((p) => p.name === port);
    return `is:${found ? JSON.stringify(found) : '-'}`;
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

/** The documents a moment of the project holds. */
export type Held = Pick<GuardModel, 'patch' | 'layout' | 'insides'> & { song: CoreDoc };

/**
 * What each thing held `after` a step of before the project was opened. Where
 * that is what the project's steps lead to `now`, it is noted as the engine
 * holds it, however its numbers are written there. The inside of a kind that
 * is not read yet is noted as the steps have it, and read before the undo is
 * checked. Nothing is noted of the ports of a kind.
 */
export function noteAfter(model: GuardModel, things: Iterable<string>, after: Held, now: Held): Map<string, string> {
    const noted = new Map<string, string>();
    const [was, is] = [after, now].map((held) => ({ ...model, ...held }));
    for (const thing of things) {
        const [scope, doc] = thing.split(SEP);
        if (doc === 'kind') continue;
        const then = holds(was!, thing);
        noted.set(thing, then === holds(is!, thing) && !(scope && !model.insides.has(scope)) ? holds(model, thing) : then);
    }
    return noted;
}

/**
 * One line of this page's taken by the engine, noted into what its step
 * expects, the moment the answer is heard (the patch then holds that line,
 * and nothing told after it). What the line touches for the first time is
 * noted as it is. What was noted for an earlier line is noted again only in
 * the parts this line writes: a value it sets, a wire it makes or takes
 * away, a node it adds, deletes or swaps. Another page's value or wire on
 * the same node, put there between two answers, stays out of what is
 * expected, so the undo sees it and stops.
 */
export function noteTaken(model: GuardModel, noted: Map<string, string>, line: string, undo: readonly string[]): void {
    const written = new Map<string, Written>();
    const fresh = new Set<string>();
    const ports = new Set<string>();
    /**
     * The nodes whose parts the line or its undo may write, by document: a
     * node written whole, the node of each value or wire written, and the
     * node each wire comes from, in the line and in its undo (which wires
     * back what a line took away). Every other node noted holds what it was
     * noted as, so it is not looked at again: an import of thousands of
     * notes would otherwise read every note again for each one answered.
     */
    const nodes = new Map<string, Set<string>>();
    let wiresUnknown = false;
    for (const [index, one] of [line, ...undo].entries()) {
        const parsed = parseLine(one);
        if (!parsed) continue;
        if (index === 0) for (const thing of parsed.keys) fresh.add(thing);
        if (parsed.doc === 'kind') {
            for (const thing of parsed.keys) ports.add(thing);
            continue;
        }
        const at = `${parsed.scope}${SEP}${parsed.doc}`;
        const was = written.get(at) ?? { parts: new Set(), whole: new Set() };
        for (const part of parsed.written.parts) was.parts.add(part);
        for (const id of parsed.written.whole) was.whole.add(id);
        written.set(at, was);
        const ids = nodes.get(at) ?? new Set();
        for (const id of parsed.written.whole) ids.add(id);
        for (const part of parsed.written.parts) ids.add(nodeOf(part.slice(2)));
        if (parsed.from) ids.add(nodeOf(parsed.from));
        nodes.set(at, ids);
        // A wire taken away with no undo said to name where it came from.
        if (index === 0 && /^unwire /.test(one.replace(/^(inside \S+ )?(layout |song )?/, '')) && !undo.length) wiresUnknown = true;
    }
    for (const thing of fresh) if (!noted.has(thing)) noted.set(thing, holds(model, thing));
    for (const [thing, was] of noted) {
        if (fresh.has(thing) && was === holds(model, thing)) continue;
        const [scope, doc, what, name] = thing.split(SEP) as [string, string, string, string];
        if (doc === 'kind') {
            if (what === 'port' && ports.has(thing)) noted.set(thing, holds(model, thing));
            if (what === 'inside' && was.startsWith('is:')) {
                // This page's own ops inside the kind: the parts they write, as they are now.
                const by = written.get(`${scope}${SEP}patch`);
                const inside = model.insides.get(scope);
                if (by && inside) noted.set(thing, `is:${writeParts(updateParts(readParts(was.slice(3)), partsOf(inside.patch), by, () => true))}`);
            }
            continue;
        }
        const by = written.get(`${scope}${SEP}${doc}`);
        const d = docOf(model, scope, doc);
        if (!by || !d || was === '?') continue;
        if (what === 'node') {
            if (by.whole.has(name)) noted.set(thing, holds(model, thing));
            else if (!wiresUnknown && !nodes.get(`${scope}${SEP}${doc}`)?.has(name)) continue;
            else {
                const next = updateParts(was === '-' ? new Map() : readParts(was), nodeParts(d, name), by, (part, value) => ofNode(part, value, name));
                noted.set(thing, writeParts(next) || '-');
            }
            continue;
        }
        const id = nodeOf(name);
        const part = what === 'set' ? `s:${name}` : `w:${name}`;
        if (by.whole.has(id) || by.parts.has(part)) noted.set(thing, holds(model, thing));
    }
}

/**
 * One line the app asked for by itself, between a person's steps: where a step
 * expects something this line writes, it expects what is there now.
 */
export function notePassed(model: GuardModel, noted: Map<string, string>, line: string, undo: readonly string[]): void {
    const expected = new Set(noted.keys());
    noteTaken(model, noted, line, undo);
    for (const thing of noted.keys()) if (!expected.has(thing)) noted.delete(thing);
}

/** Whether a step expects the input `line` sets to hold `was`, as the patch writes it. */
export function expects(noted: ReadonlyMap<string, string>, line: string, was: string | undefined): boolean {
    const within = /^inside (\S+) /.exec(line)?.[1] ?? '';
    const input = aimOf(line).split(' ').at(-1)!;
    const held = was === undefined ? undefined : heldIn(input.slice(nodeOf(input).length + 1), was);
    for (const [thing, then] of noted) {
        const [scope, doc, what, name] = thing.split(SEP) as [string, string, string, string?];
        if (scope !== within || doc !== 'patch') continue;
        if (what === 'set' && name === input && (then.slice(then.indexOf('|') + 1) || undefined) !== held) return false;
        if (what === 'node' && name === nodeOf(input) && readParts(then).get(`s:${input}`) !== held) return false;
    }
    return true;
}

/** Whether anything noted waits for the kinds or an inside to be read. */
export function unsettled(noted: ReadonlyMap<string, string>): boolean {
    for (const was of noted.values()) if (was.startsWith(TOLD)) return true;
    return false;
}

function toldIn(was: string): Told {
    const [others, total] = was.slice(TOLD.length).split(':').map(Number) as [number, number];
    return { others, total };
}

/**
 * What was noted by a count, put as what it holds once it is read: read
 * with nobody else telling more of it since, what is read is what was
 * left; someone else told more before it was read, they changed it.
 * Answers whether any still waits.
 */
export function settle(model: GuardModel, noted: Map<string, string>): boolean {
    let waiting = false;
    for (const [thing, was] of noted) {
        if (!was.startsWith(TOLD)) continue;
        const [scope, , what, name] = thing.split(SEP) as [string, string, string, string?];
        const then = toldIn(was);
        const read = model.readUpTo(toldName(scope, what));
        if (read && read.others > then.others) {
            noted.set(thing, CHANGED);
            continue;
        }
        if (!read || read.total < then.total) {
            waiting = true;
            continue;
        }
        const now = readOfKind(model, scope, what, name ?? '');
        if (now === null) waiting = true;
        else noted.set(thing, now);
    }
    return waiting;
}

/**
 * What must be read before an undo can be checked (`inside <kind>`, `ports
 * <kind>`, `song`): a kind or an inside told more of since it was last read,
 * an inside not read here any more (the engine came back, the files
 * reloaded), or the song beside the patch reloaded from its file and not
 * read again yet.
 */
export function unreadSince(model: GuardModel, noted: Map<string, string>): string[] {
    settle(model, noted);
    const reads = new Set<string>();
    for (const [thing, was] of noted) {
        if (was === CHANGED || was === '?') continue;
        const now = holds(model, thing);
        const [scope, doc, what] = thing.split(SEP) as [string, string, string];
        if (now.startsWith(TOLD) && now !== was) reads.add(toldName(scope, what));
        else if (now === '?' && scope && doc !== 'kind') reads.add(`inside ${scope}`);
        // The song beside the patch, changed in its file and not read again since.
        else if (now === '?' && !scope && doc === 'song' && !model.song) reads.add('song');
    }
    return [...reads];
}

/** Why an undo cannot go ahead: something changed elsewhere, or something that could not be read to know. */
interface Changed {
    thing: string;
    unread: boolean;
}

/**
 * The first thing that no longer holds what was noted, or null when all do.
 * What could not be read when it was noted says nothing either way. What
 * cannot be read now, or not since more was told of it, stops the undo
 * too: nobody can say it holds what this page left (read it first, with
 * {@link unreadSince}).
 */
export function changedSince(model: GuardModel, noted: Map<string, string>): Changed | null {
    settle(model, noted);
    for (const [thing, was] of noted) {
        if (was === CHANGED) return { thing, unread: false };
        if (was === '?') continue;
        const now = holds(model, thing);
        if (now === was) continue;
        if (now === '?' || now.startsWith(TOLD) || was.startsWith(TOLD)) return { thing, unread: true };
        return { thing, unread: false };
    }
    return null;
}

/** Only what the lines touch: what a step expects once some of what was noted for it was taken back. */
export function keepOnly(noted: Map<string, string>, lines: readonly string[]): Map<string, string> {
    const touched = touchedBy(lines);
    return new Map([...noted].filter(([thing]) => touched.has(thing)));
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
    if (doc === 'song') return what === 'wire' ? `the song's ${name}` : `the song's ${nodeOf(name ?? '')}`;
    if (what === 'node') return `${name}${where}`;
    if (what === 'set') return `${name}${where}`;
    return `the wire into ${name}${where}`;
}
