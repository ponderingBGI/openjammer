/**
 * Undo on a shared engine. Each page keeps its own history, made of the op
 * lines it asked for and the `undo` lines the engine answered. Several pages
 * (and agents, and a person editing the file) can edit one patch, so by the
 * time a person presses Ctrl+Z here, something they did may have been changed
 * elsewhere: a value set again, a wire put into the node they added, a node
 * moved. Taking their own edit back then would quietly throw away the other's.
 *
 * So an undo (and a redo) is guarded: when an edit is recorded, or taken back,
 * what each thing it touches holds is noted, and the step is asked for only
 * while those things still hold exactly that. Otherwise it is refused, said,
 * and the history stays where it is, so the other's work stays. A thing set to
 * something else and back again holds what it held, and does not stop it.
 *
 * What an edit touches, by the line:
 * - a node added, deleted or swapped (`node`, `del`, `kind`): the whole node,
 *   its values and every wire into or out of it;
 * - a value (`set`, `unset`): that input's constant, and the node's kind;
 * - a wire (`wire`, `unwire`): what that input listens to;
 * - each of these on the layout (`layout ...`) or inside a kind
 *   (`inside <kind> ...`) on that document;
 * - a group made or taken apart: the nodes named.
 *
 * A port of a kind made of a patch added or taken away (`inside <kind> in|out
 * ...`) is not looked at: the kinds are read again after the engine says it
 * wrote them, later than the answer, so what they hold at the answer is not
 * yet the edit's. The ops inside that go with such an edit are looked at.
 */

import type { CoreDoc } from './protocol';
import { parseOp, splitRef } from './protocol';

/** The documents a guard reads: the patch, its layout and the insides of kinds read so far. */
export interface GuardModel {
    patch: CoreDoc;
    layout: CoreDoc;
    insides: ReadonlyMap<string, { patch: CoreDoc; layout: CoreDoc }>;
}

const SEP = '\u0000';

/** The things the lines of an edit touch, as keys. */
export function touchedBy(lines: readonly string[]): Set<string> {
    const keys = new Set<string>();
    for (const line of lines) {
        let rest = line.trim();
        let scope = '';
        const inside = /^inside (\S+) (.*)$/.exec(rest);
        if (inside) {
            scope = inside[1]!;
            rest = inside[2]!;
            if (/^(in|out|remove) /.test(rest)) continue;
        }
        let doc = 'patch';
        if (rest.startsWith('layout ')) {
            doc = 'layout';
            rest = rest.slice('layout '.length);
        }
        const group = /^group \S+ (.+)$/.exec(rest);
        const ungroup = /^ungroup (\S+)$/.exec(rest);
        if (group || ungroup) {
            for (const id of (group ? group[1]! : ungroup![1]!).split(' ').filter(Boolean)) keys.add(key(scope, doc, 'node', id));
            continue;
        }
        let op;
        try {
            op = parseOp(rest);
        } catch {
            op = null;
        }
        if (!op) continue;
        switch (op.op) {
            case 'node':
            case 'del':
            case 'kind':
                keys.add(key(scope, doc, 'node', op.id));
                break;
            case 'set':
            case 'unset':
                keys.add(key(scope, doc, 'set', op.ref));
                break;
            case 'wire':
            case 'unwire':
                keys.add(key(scope, doc, 'wire', op.to));
                break;
        }
    }
    return keys;
}

function key(scope: string, doc: string, what: string, name: string): string {
    return [scope, doc, what, name].join(SEP);
}

/** What one thing holds now, written so that two of them compare. `?` when it cannot be read here. */
export function holds(model: GuardModel, thing: string): string {
    const [scope, doc, what, name] = thing.split(SEP) as [string, string, string, string?];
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

/** The first thing that no longer holds what was noted, or null when all do. */
export function changedSince(model: GuardModel, noted: ReadonlyMap<string, string>): string | null {
    for (const [thing, was] of noted) {
        const now = holds(model, thing);
        // What cannot be read now or could not then says nothing either way.
        if (now === '?' || was === '?') continue;
        if (now !== was) return thing;
    }
    return null;
}

/** A thing, in the words a person reads. */
export function describeThing(thing: string): string {
    const [scope, doc, what, name] = thing.split(SEP) as [string, string, string, string?];
    const where = scope ? ` inside ${scope}` : '';
    if (doc === 'layout') return `where ${nodeOf(name ?? '')} is${where}`;
    if (what === 'node') return `${name}${where}`;
    if (what === 'set') return `${name}${where}`;
    return `the wire into ${name}${where}`;
}
