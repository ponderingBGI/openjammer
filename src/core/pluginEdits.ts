/**
 * What a person does in a plugin's own window is a step of Ctrl+Z like any
 * other: a knob they turn, a preset they pick. The engine makes it ops on the
 * node and says what takes it back (`edited`); of a preset that is first the
 * controls it moved and a moment later the state it left the plugin in, and
 * both are one step.
 *
 * What a plugin holds is named in the patch by itself (`state`, a moment after
 * each change): that is nobody's doing, and no step stops at it.
 */

import type { HistoryEntry } from '../store/historyStore';
import type { CoreGraphBinding } from './coreGraph';
import { openedHere } from './corePlugins';
import type { CoreSession } from './CoreSession';
import { loadsSound } from './pluginSounds';
import { splitRef } from './protocol';

/** What is said within this time is one change: a preset moves many controls at once. */
const TOGETHER = 60;
/** The state a preset leaves is said within this time of the controls it moved. */
const FOLLOWS = 3000;

interface Told {
    /** What takes each input back, by its ref. */
    undo: Map<string, string>;
    timer: ReturnType<typeof setTimeout>;
}

export function attachPluginEdits(session: CoreSession, change: CoreGraphBinding['changedByPlugin']): () => void {
    const told = new Map<string, Told>();
    /** Nodes whose state the engine named, until it is known to be of a step or of none. */
    const named = new Map<string, ReturnType<typeof setTimeout>>();
    /** Inputs the patch gave nothing until the plugin's window did, and the lines that give them what the plugin had. */
    const bare = new Set<string>();
    const back = new Set<string>();
    let last: { node: string; entry: HistoryEntry; at: number } | undefined;
    /** When this page last asked for an edit of each node, and when for a state: what its plugin says just after is of that. */
    const asked = new Map<string, number>();
    const given = new Map<string, number>();
    const justNow = (when: number | undefined) => when !== undefined && performance.now() - when < FOLLOWS;
    const lineOf = (ref: string): string => {
        const [node, port] = splitRef(ref);
        const value = session.patch.nodes.get(node)?.sets.get(port);
        return value === undefined ? `unset ${ref}` : `set ${ref} ${value}`;
    };
    const forget = (node: string) => {
        clearTimeout(named.get(node));
        named.delete(node);
    };

    const step = (node: string) => {
        const { undo } = told.get(node)!;
        told.delete(node);
        if (!session.patch.nodes.has(node)) return;
        const lines = [...undo.keys()].map(lineOf);
        for (const [ref, line] of undo) if (bare.delete(ref)) back.add(line);
        const state = undo.has(`${node}.state`);
        const now = performance.now();
        if (state) forget(node);
        if (justNow((state ? asked : given).get(node))) return void change(lines, [...undo.values()]);
        const onto = state && last?.node === node && now - last.at < FOLLOWS ? last.entry : undefined;
        const entry = change(lines, [...undo.values()], 'Change the plugin', onto);
        last = entry && { node, entry, at: now };
    };

    const offs = [
        session.on('op', (op, line, own, had) => {
            if (op.op !== 'set' && op.op !== 'unset') return;
            const [node, port] = splitRef(op.ref);
            if (own) {
                asked.set(node, performance.now());
                if (port === 'state') given.set(node, performance.now());
                // Taken back to what it held before the patch named anything: the steps before knew of none.
                if (port === 'state' || back.has(line)) change([line], []);
                return;
            }
            if (had === undefined && op.op === 'set' && openedHere(node)) bare.add(op.ref);
            // A sound that loads has this in its own step.
            if (port !== 'state' || loadsSound(node)) return;
            forget(node);
            named.set(node, setTimeout(() => {
                named.delete(node);
                change([line], []);
            }, TOGETHER * 2));
        }),
        session.on('edited', (node, line) => {
            if (!openedHere(node) || loadsSound(node) || !session.patch.nodes.has(node)) return;
            const ref = line.split(' ', 2)[1]!;
            const was = told.get(node);
            clearTimeout(was?.timer);
            told.set(node, { undo: (was?.undo ?? new Map<string, string>()).set(ref, was?.undo.get(ref) ?? line), timer: setTimeout(step, TOGETHER, node) });
        }),
    ];
    return () => {
        for (const off of offs) off();
        for (const { timer } of told.values()) clearTimeout(timer);
        for (const timer of named.values()) clearTimeout(timer);
    };
}
