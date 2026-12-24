/**
 * What a person does in a plugin's own window is a step of Ctrl+Z like any
 * other: a knob they turn, a preset they pick. The engine makes it ops on the
 * node, and tells the page whose window it is what takes it back (`step`, and
 * an `edited` for each line of it).
 *
 * What a plugin holds is named in the patch by itself, a moment after it
 * changed (`named`): that is nobody's doing, and no step stops at it.
 */

import { useHistoryStore, type HistoryEntry } from '../store/historyStore';
import type { CoreGraphBinding, PluginStep } from './coreGraph';
import type { CoreSession } from './CoreSession';
import { splitRef } from './protocol';

export function attachPluginEdits(session: CoreSession, binding: Pick<CoreGraphBinding, 'recordPluginStep' | 'pluginStateNamed'>): () => void {
    /** The step whose lines are being told. */
    let coming: (PluginStep & { node: string; count: number; more: boolean }) | null = null;
    /** The last step of each node, for what is told of it later. */
    const last = new Map<string, HistoryEntry>();
    /** The state the patch names for each node, and the one it named before, where this page saw it. */
    const states = new Map<string, { value: string | undefined; was: { value: string | undefined } | undefined }>();
    /** What was told in the middle of another edit, a clip being dragged say: it is no part of that. */
    let later: Array<() => void> = [];
    const apart = (act: () => void) => {
        if (later.length || useHistoryStore.getState().open) later.push(act);
        else act();
    };
    const now = (ref: string): string => {
        const [node, port] = splitRef(ref);
        const value = session.patch.nodes.get(node)?.sets.get(port);
        return value === undefined ? `unset ${ref}` : `set ${ref} ${value}`;
    };

    const offs = [
        session.on('step', (node, count, { more, owes, bare }) => {
            coming = { node, count, more, owes, bare: bare.map((port) => `${node}.${port}`), lines: [], undo: [] };
        }),
        session.on('edited', (node, line) => {
            if (coming?.node !== node) return;
            coming.undo.push(line);
            coming.lines.push(now(line.split(' ', 2)[1]!));
            if (coming.undo.length < coming.count) return;
            const step = coming;
            coming = null;
            apart(() => {
                if (!session.patch.nodes.has(node)) return;
                last.set(node, binding.recordPluginStep(step, step.more ? last.get(node) : undefined));
            });
        }),
        session.on('named', (node) => {
            const line = now(`${node}.state`);
            const was = states.get(node)?.was;
            apart(() => { if (session.patch.nodes.has(node)) binding.pluginStateNamed(line, was, last.get(node)); });
        }),
        session.on('op', (op) => {
            if (op.op === 'del') last.delete(op.id);
            if (op.op === 'del' || op.op === 'node') states.delete(op.id);
            if (op.op !== 'set' && op.op !== 'unset') return;
            const [node, port] = splitRef(op.ref);
            if (port !== 'state') return;
            const before = states.get(node);
            states.set(node, { value: op.op === 'set' ? op.value : undefined, was: before && { value: before.value } });
        }),
        session.on('loaded', () => states.clear()),
        useHistoryStore.subscribe(({ open }) => {
            if (open || !later.length) return;
            queueMicrotask(() => {
                if (useHistoryStore.getState().open) return;
                const acts = later;
                later = [];
                for (const act of acts) act();
            });
        }),
    ];
    return () => {
        later = [];
        for (const off of offs) off();
    };
}
