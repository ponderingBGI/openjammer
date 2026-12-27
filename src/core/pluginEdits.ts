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
import { writtenAt } from './coreGroups';
import type { CoreSession } from './CoreSession';
import { playerOf } from './names';
import { takeAsked, usePluginSounds, type AskedSound } from './pluginSounds';
import { aimOf, parseOp, splitRef, type CoreOp } from './protocol';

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
    /** A node by where it is written: of two groups of one kind, what is done in one is done in both. Null once it is gone. */
    const placeOf = (node: string): string | null => {
        const at = writtenAt(session, node);
        return at?.doc.nodes.has(at.local) ? at.within + at.local : null;
    };
    /** The line that gives an input what it has now. */
    const now = (node: string, port: string): string => {
        const at = writtenAt(session, node);
        const value = at?.doc.nodes.get(at.local)?.sets.get(port);
        const ref = `${at?.local ?? node}.${port}`;
        return `${at?.within ?? ''}${value === undefined ? `unset ${ref}` : `set ${ref} ${value}`}`;
    };

    /** The line that gives the input a line sets what it has now. A knob on the front of a group is the group's, not the node's whose window it is in. */
    const nowOf = (line: string): string => {
        const [, within = '', kind, ref = ''] = /^(inside (\S+) )?(\S+)$/.exec(aimOf(line)) ?? [];
        const [node, port] = splitRef(ref);
        const doc = kind === undefined ? session.patch : session.insides.get(kind)?.patch;
        const value = doc?.nodes.get(node)?.sets.get(port);
        return `${within}${value === undefined ? `unset ${ref}` : `set ${ref} ${value}`}`;
    };
    /** An input of a node's, or of a group's around it, which is said with its name. */
    const inputOf = (node: string, input: string): [node: string, port: string] => (input.includes('.') ? splitRef(input) : [node, input]);

    /** Record what was done to a node: part of its sound's step, or of what added it, when it comes with one. */
    const record = (place: string, step: PluginStep, more: boolean, comes?: Taken, also?: () => void) => {
        const taken = comes ?? sounds.get(place);
        // A knob turned after its step came is a step of its own.
        const sound = comes || more || !taken?.came ? taken : undefined;
        if (sound && !comes) sound.came = true;
        if (sound?.adds) {
            binding.changedByPlugin(step.lines, step.undo);
            return;
        }
        const onto = sound?.step ?? (more ? last.get(place) : undefined);
        const { entries, cursor } = useHistoryStore.getState();
        // More of what was taken back meanwhile goes back too.
        if (onto && !entries.slice(0, cursor).includes(onto)) {
            binding.takeBack(step.undo);
            return;
        }
        const entry = binding.recordPluginStep({ ...step, ...(sound && { label: sound.sound.name }) }, onto, also);
        last.set(place, entry);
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
            const place = placeOf(node);
            if (place === null) return;
            record(place, { lines, undo, bare: [], owes: false }, false, sounds.get(place) ?? asked, () => {
                if (track) useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: track.id, name });
            });
        });
    };

    /** An op was made, on the patch or inside a kind. */
    const made = (within: string, op: CoreOp) => {
        if (op.op === 'del') {
            last.delete(within + op.id);
            sounds.delete(within + op.id);
        }
        if (op.op === 'del' || op.op === 'node') states.delete(within + op.id);
        if (op.op !== 'set' && op.op !== 'unset') return;
        const [node, port] = splitRef(op.ref);
        if (port !== 'state') return;
        // The sound that is in it is over, or named with it.
        const place = within + node;
        sounds.delete(place);
        const before = states.get(place);
        states.set(place, { value: op.op === 'set' ? op.value : undefined, was: before && { value: before.value } });
    };

    const offs = [
        session.on('step', (node, count, { more, owes, bare }) => {
            coming = { node, count, more, owes, bare: bare.map((input) => aimOf(now(...inputOf(node, input)))), lines: [], undo: [] };
        }),
        session.on('edited', (node, line) => {
            if (coming?.node !== node) return;
            coming.undo.push(line);
            coming.lines.push(nowOf(line));
            if (coming.undo.length < coming.count) return;
            const step = coming;
            coming = null;
            apart(() => {
                const place = placeOf(node);
                if (place !== null) record(place, step, step.more);
            });
        }),
        session.on('sounded', (node, file, key) => {
            const asked = takeAsked(node, file, key);
            const place = placeOf(node);
            if (!asked || place === null) return;
            const before = sounds.get(place);
            // One right after another is part of what that is part of.
            const sound: Taken = { ...asked, adds: before?.adds ?? asked.adds };
            sounds.set(place, sound);
            void callAfter(node, sound);
        }),
        session.on('named', (node) => {
            const line = now(node, 'state');
            const was = states.get(placeOf(node) ?? '')?.was;
            apart(() => {
                const place = placeOf(node);
                if (place !== null) binding.pluginStateNamed(line, was, last.get(place));
            });
        }),
        session.on('op', (op) => made('', op)),
        session.on('inside', (kind, line) => {
            if (/^(?:(?:un)?set|node|del) /.test(line)) made(`inside ${kind} `, parseOp(line)!);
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
