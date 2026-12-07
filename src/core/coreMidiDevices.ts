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
import { addNodeLines } from './projection';
import { parseConst, quoteText } from './protocol';

/** The id a device of the engine has in `midiStore`: its name, which is what a node chooses. */
export const coreDeviceId = (name: string) => `core:${name}`;

/** The name a `midiStore` id of the engine's stands for. */
export const nameOfDeviceId = (id: string) => (id.startsWith('core:') ? id.slice('core:'.length) : id);

/** A device of the engine as `midiStore` keeps one: always connected, since the engine lists only open ones. */
export function deviceInfo(name: string): MIDIDeviceInfo {
    return { id: coreDeviceId(name), name, manufacturer: '', state: 'connected', type: 'input' };
}

/** The text a node's input holds, unquoted, or `''`. */
function textInput(binding: CoreGraphBinding, node: string, port: string): string {
    const written = binding.session.patch.nodes.get(node)?.sets.get(port);
    if (!written) return '';
    try {
        const value = parseConst(written);
        return value.type === 'text' ? value.value : '';
    } catch {
        return '';
    }
}

/** The `midi.in` nodes whose `name` hears a device. */
export function nodesHearing(binding: CoreGraphBinding, device: string): string[] {
    const found: string[] = [];
    for (const [id, node] of binding.session.patch.nodes) {
        if (node.kind === 'midi.in' && nameMatches(textInput(binding, id, 'name'), device)) found.push(id);
    }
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
    if (name) texts.set('name', name);
    if (preset) texts.set('map', preset.map);
    const { id, lines } = addNodeLines(binding.model(), 'midi.in', at, new Map(), new Set(), texts);
    const refused = await binding.applyEach(lines, `Add ${name || 'MIDI in'}`);
    if (refused.length) return null;
    useGraphStore.setState({ selectedNodeIds: new Set([id]), selectedConnectionIds: new Set() });
    return id;
}

/** Choose a device for a `midi.in` by its name, and give it a preset's map when it has none, as one step of undo. */
export async function chooseDevice(binding: CoreGraphBinding, node: string, name: string, presetId: string): Promise<boolean> {
    const preset = CORE_PRESETS[presetId];
    const lines = [`set ${node}.name ${quoteText(name)}`];
    if (preset && !textInput(binding, node, 'map')) lines.push(`set ${node}.map ${quoteText(preset.map)}`);
    const refused = await binding.applyEach(lines, `Choose ${name || 'a device'}`);
    return refused.length === 0;
}
