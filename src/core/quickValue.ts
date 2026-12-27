/**
 * Incremental value-only projection for top-level node parameter edits.
 *
 * Turning a dial or typing a text/colour value on one card must not re-project
 * thousands of unrelated cards, cables, and backstage nodes. Any edit outside
 * the strictly safe single-card value set falls back cleanly to full `projectGraph`.
 */

import type { GraphNode } from '../engine/types';
import { TRACK_KIND } from './backstage';
import { faceData, faceForKind } from './faces';
import { SWAY_KIND } from './joins';
import { KEYS_KIND } from './keysModes';
import { MACHINE } from './machines';
import { AUDIO_IN_KIND, CORE_DRIVEN_KEY, CORE_KIND_KEY, CORE_SWAYS_KEY } from './nodeKeys';
import { PLAYER } from './playsAtOnce';
import {
    isBytesInput,
    isColourInput,
    isNumberInput,
    isTextInput,
    numberOf,
    type CoreModel,
    type CoreOverlay,
} from './projection';
import { parseConst, splitRef, type KindPort } from './protocol';

/** Kinds whose constant values can affect other cards, visibility, names, or keyboard bindings. */
const FULL_REPROJECT_KINDS: ReadonlySet<string> = new Set([
    TRACK_KIND,
    AUDIO_IN_KIND,
    SWAY_KIND,
    KEYS_KIND,
    PLAYER,
    MACHINE,
    'audio.out',
    'ctl.transport',
    'audio.voice',
]);

function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
        return true;
    }
    const keysA = Object.keys(a as Record<string, unknown>);
    const keysB = Object.keys(b as Record<string, unknown>);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i++) {
        const key = keysA[i]!;
        if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
        if (!sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
    }
    return true;
}

function constantOf(model: CoreModel, overlay: CoreOverlay, id: string, port: string): string | undefined {
    const over = overlay.sets.get(`${id}.${port}`);
    if (over !== undefined) return over;
    return model.patch.nodes.get(id)?.sets.get(port);
}

function textOf(model: CoreModel, overlay: CoreOverlay, id: string, port: KindPort): string {
    const written = constantOf(model, overlay, id, port.name);
    if (written !== undefined) {
        try {
            const value = parseConst(written);
            if (value.type === 'text') return value.value;
        } catch {
            // Fall through to the default.
        }
    }
    return typeof port.default === 'string' ? port.default : '';
}

function colourOf(model: CoreModel, overlay: CoreOverlay, id: string, port: KindPort): [number, number, number, number] {
    const written = constantOf(model, overlay, id, port.name);
    if (written !== undefined) {
        try {
            const value = parseConst(written);
            if (value.type === 'colour') return value.value;
        } catch {
            // Fall through to the default.
        }
    }
    return Array.isArray(port.default) && port.default.length === 4 ? [...port.default] as [number, number, number, number] : [0, 0, 0, 1];
}

/**
 * Whether setting/unsetting top-level `<node>.<port>` is guaranteed to affect
 * only that card's `data` (never visibility, ports/follows, sways, names, or cables).
 */
export function canQuickSetRef(
    model: CoreModel,
    nodes: ReadonlyMap<string, GraphNode>,
    ref: string,
): string | null {
    let id: string;
    let portName: string;
    try {
        [id, portName] = splitRef(ref);
    } catch {
        return null;
    }
    const card = nodes.get(id);
    if (!card || card.parentId !== null || card.childIds.length > 0) return null;
    const node = model.patch.nodes.get(id);
    if (!node || FULL_REPROJECT_KINDS.has(node.kind)) return null;
    const kind = model.kinds.get(node.kind);
    if (!kind || kind.patch) return null;
    // A kind that has been re-typed since the card was drawn needs a full reproject.
    if (card.data[CORE_KIND_KEY] !== node.kind) return null;
    const port = kind.in.find((item) => item.name === portName);
    // Setting/unsetting a `from` input toggles `port.follows` on the card's sockets.
    if (!port || port.from) return null;
    if (!isNumberInput(port) && !isTextInput(port) && !isColourInput(port) && !isBytesInput(port)) return null;
    return id;
}

/**
 * Re-project only `card.data` for one top-level node whose values changed.
 * Returns `card` unchanged when data matches, a new `GraphNode` when changed,
 * or `null` when a full reprojection is required.
 */
export function reprojectNodeValues(
    model: CoreModel,
    overlay: CoreOverlay,
    card: GraphNode,
    id: string,
): GraphNode | null {
    const node = model.patch.nodes.get(id);
    if (!node || FULL_REPROJECT_KINDS.has(node.kind)) return null;
    const kind = model.kinds.get(node.kind);
    if (!kind || kind.patch || card.data[CORE_KIND_KEY] !== node.kind) return null;

    const data: Record<string, unknown> = {
        [CORE_KIND_KEY]: node.kind,
        [CORE_DRIVEN_KEY]: card.data[CORE_DRIVEN_KEY] ?? {},
    };
    if (CORE_SWAYS_KEY in card.data) data[CORE_SWAYS_KEY] = card.data[CORE_SWAYS_KEY];

    const face = faceForKind(node.kind);
    if (face) {
        Object.assign(data, faceData(face, (port) => numberOf(model, overlay, id, port)));
    } else {
        for (let i = 0; i < kind.in.length; i++) {
            const port = kind.in[i]!;
            if (isNumberInput(port)) data[port.name] = numberOf(model, overlay, id, port.name);
            else if (isTextInput(port)) data[port.name] = textOf(model, overlay, id, port);
            else if (isColourInput(port)) data[port.name] = colourOf(model, overlay, id, port);
            else if (isBytesInput(port)) data[port.name] = node.sets.get(port.name) ?? '';
        }
    }
    const ui = overlay.ui.get(id);
    if (ui) Object.assign(data, ui);

    return sameValue(card.data, data) ? card : { ...card, data };
}
