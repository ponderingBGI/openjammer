/**
 * Which inputs a card draws a control for. Each has its socket at the control
 * (`Jack`), so an open card says every input once: what is left has a socket
 * in the list above the face.
 */

import type { CoreInside } from './CoreSession';
import { isGroupKind } from './coreGroups';
import { splitRef, type Kind, type KindPort } from './protocol';
import { inWebCore } from './coreSwitch';
import { faceForKind } from './faces';
import { PLUGIN_OWN } from './corePlugins';
import { folded, isSocketOnly, PANEL_DIALS, panelDraws } from './liveFaces';
import { isSwitch } from './passes';
import { isBytesInput, isColourInput, isNumberInput, isTextInput, triggerInputs } from './projection';

/**
 * The inputs that choose a device of the computer: no control for them on the
 * engine in a page, which opens none (the browser's MIDI reaches a node from
 * its MIDI button).
 */
const DEVICE_INPUTS: Readonly<Record<string, readonly string[]>> = {
    'midi.in': ['device', 'name'],
};

/** Whether the generic face draws an input. `params` are the parameters a plugin has on its face. */
export function onGenericFace(kind: Kind, port: KindPort, params?: ReadonlySet<string> | null): boolean {
    if (isSwitch(kind, port.name) || panelDraws(kind.id, port.name) || isSocketOnly(kind.id, port.name)) return false;
    if (inWebCore() && DEVICE_INPUTS[kind.id]?.includes(port.name)) return false;
    // A plugin's state is saved from its panel, not loaded from a file.
    if (kind.plugin && PLUGIN_OWN.has(port.name)) return false;
    if (isNumberInput(port)) return !params || params.has(port.name);
    return isTextInput(port) || isColourInput(port) || isBytesInput(port) || triggerInputs(kind).includes(port);
}

/** The inputs the card of a kind draws a control for, by its hand-made face or the generic one. */
export function faceInputs(kind: Kind, params?: ReadonlySet<string> | null): Set<string> {
    const own = faceForKind(kind.id);
    if (own) return new Set([...own.bind.filter((binding) => !binding.boolean).map((binding) => binding.port), ...own.sockets ?? []]);
    return new Set([...PANEL_DIALS[kind.id] ?? [], ...kind.in.filter((port) => onGenericFace(kind, port, params)).map((port) => port.name)]);
}

/** Names that say nothing by themselves: the node they are on does. */
const NAMELESS = new Set(['a', 'b', 'value']);

/** What a dial on a group's card is called: its port, or, where that is only somebody's `value`, whose it is. */
export function groupDialName(port: KindPort): string {
    const [id, input] = splitRef(port.inside?.[0] ?? '');
    return id && NAMELESS.has(input) && (port.name === input || port.name === `${id}_${input}`) ? id.replace(/[_-]+/g, ' ') : port.name;
}

/**
 * The numbers a group's card has a dial for: those of its own inputs that lead
 * to a dial on a card inside it. What a keyboard brings along (its bend, its
 * pedal) is folded away in there, so a cable from it makes no dial out here.
 */
export function groupDials(group: Kind, session: { kinds: ReadonlyMap<string, Kind>; insides: ReadonlyMap<string, CoreInside> }, driven: Readonly<Record<string, string>>): Set<string> {
    const inside = session.insides.get(group.id)?.patch.nodes;
    const leadsToDial = (port: KindPort) => (port.inside ?? []).some((lead) => {
        const [id, input] = splitRef(lead);
        const kind = session.kinds.get(inside?.get(id)?.kind ?? '');
        if (!kind || (port.name in driven && folded(kind.id, input))) return false;
        return (isGroupKind(kind) && session.insides.has(kind.id) ? groupDials(kind, session, port.name in driven ? { [input]: driven[port.name]! } : {}) : faceInputs(kind)).has(input);
    });
    return new Set(group.in.filter((port) => isNumberInput(port) && leadsToDial(port)).map((port) => port.name));
}
