/**
 * MIDI devices on the core, as the device browser and its toasts choose
 * them: a device is heard by its name, so a node keeps it whatever number the
 * engine lists it under. A new `midi.in` is added with `name` set (and a
 * preset's `map`), or a node has its `name` set, one step of undo each.
 */

import type { MIDIDeviceInfo } from '../midi/types';
import { useCanvasStore } from '../store/canvasStore';
import { useGraphStore } from '../store/graphStore';
import { CORE_PRESETS, nameMatches } from './coreControllers';
import type { CoreGraphBinding } from './coreGraph';
import { scopeOf, scopedLines, splitStoreId } from './coreGroups';
import { parseConst, quoteText, type CoreDoc } from './protocol';

/** The id a device of the engine has in `midiStore`: its name, which is what a node chooses. */
export const coreDeviceId = (name: string) => `core:${name}`;

/** The name a `midiStore` id of the engine's stands for. */
export const nameOfDeviceId = (id: string) => (id.startsWith('core:') ? id.slice('core:'.length) : id);

/**
 * A device of the engine as `midiStore` keeps one: always connected, since the
 * engine lists only open ones, with the number `device` takes when it is known.
 */
export function deviceInfo(name: string, number?: number): MIDIDeviceInfo {
    return { id: coreDeviceId(name), name, manufacturer: '', state: 'connected', type: 'input', ...(number === undefined ? {} : { number }) };
}

/** A node by its store id, at the top or inside a group (`g/m`), when that inside is read. */
function nodeOf(binding: CoreGraphBinding, id: string) {
    const { holder, local } = splitStoreId(id);
    return scopeOf(binding.model(), binding.session.insides, holder)?.model.patch.nodes.get(local);
}

/** Whether a store id is a `midi.in`, at the top or inside a group. */
export function isMidiIn(binding: CoreGraphBinding, id: string): boolean {
    return nodeOf(binding, id)?.kind === 'midi.in';
}

/** The text a node's input holds, unquoted, or `''`. */
function textInput(binding: CoreGraphBinding, node: string, port: string): string {
    return textOf(nodeOf(binding, node)?.sets.get(port));
}

function textOf(written: string | undefined): string {
    if (!written) return '';
    try {
        const value = parseConst(written);
        return value.type === 'text' ? value.value : '';
    } catch {
        return '';
    }
}

/** The input of the computer a name chooses, as the engine does (`named`): the whole name first, then a part of it. */
export function inputNamed(inputs: Iterable<MIDIDeviceInfo>, name: string): MIDIDeviceInfo | undefined {
    const list = [...inputs];
    return list.find((input) => input.name.toLowerCase() === name.trim().toLowerCase()) ?? list.find((input) => nameMatches(name, input.name));
}

/** The `midi.in` nodes at the top of the patch that hear the computer's input `n`, on `channel` (1 to 16). */
export function nodesHearingInput(patch: CoreDoc, inputs: Iterable<MIDIDeviceInfo>, n: number, channel = 1): string[] {
    const list = [...inputs];
    return [...patch.nodes].filter(([, node]) => {
        if (node.kind !== 'midi.in') return false;
        const only = Number(node.sets.get('channel') ?? 0);
        if (only > 0 && only !== channel) return false;
        const name = textOf(node.sets.get('name'));
        if (name.trim()) return inputNamed(list, name)?.number === n;
        const device = Number(node.sets.get('device') ?? 0);
        return device === 0 || device === n;
    }).map(([id]) => id);
}

/** How deep groups inside groups are looked into for a `midi.in`. */
const MOST_DEPTH = 8;

/** The `midi.in` nodes whose `name` hears a device, inside the groups that are read too. */
export function nodesHearing(binding: CoreGraphBinding, device: string): string[] {
    const found: string[] = [];
    const look = (doc: CoreDoc, prefix: string, depth: number) => {
        for (const [local, node] of doc.nodes) {
            const id = `${prefix}${local}`;
            if (node.kind === 'midi.in' && nameMatches(textInput(binding, id, 'name'), device)) found.push(id);
            const inside = binding.session.insides.get(node.kind);
            if (inside && depth < MOST_DEPTH) look(inside.patch, `${id}/`, depth + 1);
        }
    };
    look(binding.session.patch, '', 0);
    return found;
}

function canvasCenter(): { x: number; y: number } {
    const { pan, zoom } = useCanvasStore.getState();
    return { x: (window.innerWidth / 2 - pan.x) / zoom - 150, y: (window.innerHeight / 2 - pan.y) / zoom - 120 };
}

/**
 * Add a `midi.in` that hears a device by its name, with a preset's map, as one
 * step of undo, and choose it. Resolves to its id, or null when refused.
 */
export async function addMidiIn(binding: CoreGraphBinding, name: string, presetId: string, at = canvasCenter()): Promise<string | null> {
    const preset = CORE_PRESETS[presetId];
    const texts = new Map<string, string>();
    if (name) texts.set('name', quoteText(name));
    if (preset) texts.set('map', quoteText(preset.map));
    // Through the binding, which hands each add a free id though another is on its way.
    const id = await binding.addKind('midi.in', at, new Map(), texts);
    if (!id) return null;
    useGraphStore.setState({ selectedNodeIds: new Set([id]), selectedConnectionIds: new Set() });
    return id;
}

/**
 * Choose a device for a `midi.in` by its name, and give it a preset's map when
 * it has none, as one step of undo. A node inside a group (`g/m`) is changed
 * inside its kind. Resolves to false when refused, or when that inside is not read.
 */
export async function chooseDevice(binding: CoreGraphBinding, node: string, name: string, presetId: string): Promise<boolean> {
    const { holder, local } = splitStoreId(node);
    const level = scopeOf(binding.model(), binding.session.insides, holder);
    if (!level) return false;
    const preset = CORE_PRESETS[presetId];
    const lines = [`set ${local}.name ${quoteText(name)}`];
    if (preset && !textInput(binding, node, 'map')) lines.push(`set ${local}.map ${quoteText(preset.map)}`);
    const refused = await binding.applyEach(scopedLines(level.kind, lines), `Choose ${name || 'a device'}`);
    return refused.length === 0;
}
