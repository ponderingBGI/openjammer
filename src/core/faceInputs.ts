/**
 * Which inputs a card draws a control for. Each has its socket at the control
 * (`Jack`), so an open card says every input once: what is left has a socket
 * in the list above the face.
 */

import type { Kind, KindPort } from './protocol';
import { inWebCore } from './coreSwitch';
import { faceForKind } from './faces';
import { PLUGIN_OWN } from './corePlugins';
import { PANEL_DIALS, panelDraws } from './liveFaces';
import { isBytesInput, isColourInput, isNumberInput, isTextInput, triggerInputs } from './projection';

/**
 * The inputs that choose a device of the computer: no control for them on the
 * engine in a page, which opens none (the browser's MIDI reaches a node from
 * its MIDI button, and a page hears no input).
 */
const DEVICE_INPUTS: Readonly<Record<string, readonly string[]>> = {
    'midi.in': ['device', 'name'],
    'audio.in': ['channel'],
};

/** Whether the generic face draws an input. `params` are the parameters a plugin has on its face. */
export function onGenericFace(kind: Kind, port: KindPort, params?: ReadonlySet<string> | null): boolean {
    if (panelDraws(kind.id, port.name)) return false;
    if (inWebCore() && DEVICE_INPUTS[kind.id]?.includes(port.name)) return false;
    // A plugin's state is saved from its panel, not loaded from a file.
    if (kind.plugin && PLUGIN_OWN.has(port.name)) return false;
    if (isNumberInput(port)) return !params || params.has(port.name);
    return isTextInput(port) || isColourInput(port) || isBytesInput(port) || triggerInputs(kind).includes(port);
}

/** The inputs the card of a kind draws a control for, by its hand-made face or the generic one. */
export function faceInputs(kind: Kind, params?: ReadonlySet<string> | null): Set<string> {
    const own = faceForKind(kind.id);
    if (own) return new Set(own.bind.filter((binding) => !binding.boolean).map((binding) => binding.port));
    return new Set([...PANEL_DIALS[kind.id] ?? [], ...kind.in.filter((port) => onGenericFace(kind, port, params)).map((port) => port.name)]);
}
