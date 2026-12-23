/**
 * What the panel of dials (`AutoParamPanel`) is drawn from: the parameters of a
 * card, taken from its definition. A kind's come from its ports
 * (`core/projection.ts`, `genericDefinition`), a card's from `registry.ts`.
 */

import type { NodeDefinition, NodeType, UiKind } from './types';
import { getNodeDefinition } from './registry';

/** Declares one numeric parameter, addressed by `id`. */
export interface ParamDecl {
    id: number;
    name: string;
    min: number;
    max: number;
    default: number;
    module?: string;
    /** How far apart its values are: 1 for one that counts. */
    step?: number;
    /** What it chooses among: the place in the list is the value (`isSwitch` for off and on). */
    choices?: readonly string[];
    /** It has no least or no most: a number to type or to pull, not a dial. */
    open?: boolean;
    /** What its least value stands for ("all", "auto"). */
    least?: string;
    /** How its number is read, where it is no plain one: a part of a whole, or a key. */
    reads?: 'percent' | 'key';
    automatable?: boolean;
    hidden?: boolean;
    readOnly?: boolean;
    valueText?: string;
    /** The unit shown after its value ("s", "Hz"), from a kind's `unit=`. */
    suffix?: string;
    /** What the name is on a card, where it differs from `name`. */
    shownAs?: string;
}

/** What a card's panel is drawn from. */
export interface PluginManifest {
    id: string;
    name: string;
    ui: UiKind;
    params: readonly ParamDecl[];
}

/** The manifest of a kind, from the definition it is registered with (`dynamicRegistry.ts`). */
export function manifestForDynamic(id: string, def: NodeDefinition): PluginManifest {
    return { id, name: def.name, ui: def.ui, params: def.params ?? [] };
}

/** The manifest of a card with no definition of its own kind: Pan and Width. */
export function manifestFor(type: NodeType): PluginManifest {
    return manifestForDynamic(`builtin.${type}`, getNodeDefinition(type));
}
