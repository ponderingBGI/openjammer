/**
 * What a person does in a plugin's own window is a step of Ctrl+Z like any
 * other: a knob they turn, a preset they pick. The engine makes it ops on the
 * node, and tells the page whose window it is what takes it back (`step`, and
 * an `edited` for each line of it). A sound the page had a plugin load
 * (`pluginSounds.ts`) is told in the same way, once it is there; the card is
 * then called after it, in that step.
 *
 * What a plugin holds is named in the patch by itself, a moment after it
 * changed (`named`): that is nobody's doing, and no step stops at it.
 */

import { useArrangementStore } from '../store/arrangementStore';
import { useGraphStore } from '../store/graphStore';
import { useHistoryStore, type HistoryEntry } from '../store/historyStore';
import type { CoreGraphBinding, PluginStep } from './coreGraph';
import type { CoreSession } from './CoreSession';
import { playerOf } from './names';
import { takeAsked, usePluginSounds, type AskedSound } from './pluginSounds';
import { splitRef } from './protocol';

type Taken = AskedSound & { came?: boolean; step?: HistoryEntry };

export function attachPluginEdits(session: CoreSession, binding: Pick<CoreGraphBinding, 'recordPluginStep' | 'takeBack' | 'pluginStateNamed' | 'changedByPlugin' | 'rename'>): () => void {
    /** The step whose lines are being told. */
    let coming: (PluginStep & { node: string; count: number; more: boolean }) | null = null;
    /** The last step of each node, for what is told of it later. */
    const last = new Map<string, HistoryEntry>();
    /** The sound a node's plugin has just taken, until it is given another state or the one that left it in is named; whether its step came, and which that is. */
    const sounds = new Map<string, Taken>();
    /** The state the patch names for each node, and the one it named before, where this page saw it. */
    const states = new Map<string, { value: string | undefined; was: { value: string | undefined } | undefined }>();
    /** What was told in the middle of another edit, a clip being dragged say: it is no part of that. */
    let later: Array<() => void> = [];
    let over = false;
    const apart = (act: () => void) => {
        if (later.length || useHistoryStore.getState().open) later.push(act);
        else act();
    };
    const now = (ref: string): string => {
        const [node, port] = splitRef(ref);
        const value = session.patch.nodes.get(node)?.sets.get(port);
        return value === undefined ? `unset ${ref}` : `set ${ref} ${value}`;
    };

    /** Record what was done to a node: part of its sound's step, or of what added it, when it comes with one. */
    const record = (node: string, step: PluginStep, more: boolean, comes?: Taken, also?: () => void) => {
        const taken = comes ?? sounds.get(node);
        // A knob turned after its step came is a step of its own.
        const sound = comes || more || !taken?.came ? taken : undefined;
        if (sound && !comes) sound.came = true;
        if (sound?.adds) {
            binding.changedByPlugin(step.lines, step.undo);
            return;
        }
        const onto = sound?.step ?? (more ? last.get(node) : undefined);
        const { entries, cursor } = useHistoryStore.getState();
        // More of what was taken back meanwhile goes back too.
        if (onto && !entries.slice(0, cursor).includes(onto)) {
            binding.takeBack(step.undo);
            return;
        }
        const entry = binding.recordPluginStep({ ...step, ...(sound && { label: sound.sound.name }) }, onto, also);
        last.set(node, entry);
        if (sound) sound.step = entry;
    };
    /** The card says what it plays, unless the person has a name for it. So does the track that is called like the card. */
    const callAfter = async (node: string, asked: Taken) => {
        const card = useGraphStore.getState().nodes.get(node);
        const { name } = asked.sound;
        if (!card || card.name === name || (card.named && !usePluginSounds.getState().sounds.some((sound) => sound.name === card.name))) return;
        const track = asked.adds ? undefined : playerOf(card);
        const { ok, lines, undo } = await binding.rename(node, name, false);
        if (!ok || over) return;
        apart(() => {
            record(node, { lines, undo, bare: [], owes: false }, false, sounds.get(node) ?? asked, () => {
                if (track) useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: track.id, name });
            });
        });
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
                if (session.patch.nodes.has(node)) record(node, step, step.more);
            });
        }),
        session.on('sounded', (node, file, key) => {
            const asked = takeAsked(node, file, key);
            if (!asked) return;
            const before = sounds.get(node);
            // One right after another is part of what that is part of.
            const sound: Taken = { ...asked, adds: before?.adds ?? asked.adds };
            sounds.set(node, sound);
            void callAfter(node, sound);
        }),
        session.on('named', (node) => {
            const line = now(`${node}.state`);
            const was = states.get(node)?.was;
            apart(() => {
                if (session.patch.nodes.has(node)) binding.pluginStateNamed(line, was, last.get(node));
            });
        }),
        session.on('op', (op) => {
            if (op.op === 'del') {
                last.delete(op.id);
                sounds.delete(op.id);
            }
            if (op.op === 'del' || op.op === 'node') states.delete(op.id);
            if (op.op !== 'set' && op.op !== 'unset') return;
            const [node, port] = splitRef(op.ref);
            if (port !== 'state') return;
            // The sound that is in it is over, or named with it.
            sounds.delete(node);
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
        over = true;
        later = [];
        for (const off of offs) off();
    };
}
