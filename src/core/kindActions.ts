/**
 * The add-node menu on the core: one action per kind the engine said it has,
 * in the same Action registry the right-click menu and the Ctrl+K palette read.
 *
 * The menu groups actions by `path[0]` and the palette searches title, group and
 * keywords, so registering these is all it takes for both surfaces to offer the
 * kinds with the look and the search they already have. The old type list is
 * withdrawn in core mode (`buildNodeActions` in `useCommandSources.ts`).
 *
 * Groups follow the kind id's prefix (`audio.filter` -> `audio`), each with a
 * word a person reads; a prefix this table does not know is shown title-cased,
 * so a new family of kinds appears without a change here.
 */

import type { Action, ActionCtx } from '../store/commandRegistry';
import { kindTitle } from './projection';
import type { Kind } from './protocol';

/** The menu group of each kind prefix, in the order the menu shows them. */
export const KIND_GROUPS: Readonly<Record<string, string>> = {
    audio: 'Sound',
    keys: 'Play',
    midi: 'Play',
    note: 'Notes',
    ctl: 'Control',
    text: 'Text',
    colour: 'Colour',
    picture: 'Picture',
    comfy: 'ComfyUI',
    clap: 'Plugins',
    vst3: 'Plugins',
    au: 'Plugins',
};

/** The id prefix of a kind: `audio.filter` -> `audio`. */
export function kindPrefix(kind: string): string {
    const dot = kind.indexOf('.');
    return dot > 0 ? kind.slice(0, dot) : kind;
}

/** The menu group a kind is listed under. */
export function kindGroup(kind: string): string {
    const prefix = kindPrefix(kind);
    return KIND_GROUPS[prefix] ?? prefix.charAt(0).toUpperCase() + prefix.slice(1);
}

/** The action id that adds a kind. */
export const kindActionId = (kind: string) => `node.add.core.${kind}`;

// Ranked by group, so the plugin formats share one place in the menu and
// their plugins sort by name together, whatever the format.
const order = [...new Set(Object.values(KIND_GROUPS))];
const rank = (kind: string) => {
    const at = order.indexOf(kindGroup(kind));
    return at < 0 ? order.length : at;
};

/** A blueprint that comes with ComfyUI: found by its name, so that the word "comfy" finds what the person made. */
const shipped = (kind: Kind) => Boolean(kind.comfyui && !kind.comfyui.file);

/**
 * One "Add <kind>" action per kind, grouped by prefix and sorted within a group
 * by name. `add` runs with the surface's context (the clicked canvas point).
 * A kind of an add-on that is not on (`on`) is found by searching and is in no
 * menu: choosing it adds it.
 */
export function kindActions(kinds: Iterable<Kind>, add: (kind: string, ctx?: ActionCtx) => void, on: (kind: Kind) => boolean = () => true): Action[] {
    const sorted = [...kinds].sort((a, b) => rank(a.id) - rank(b.id) || kindGroup(a.id).localeCompare(kindGroup(b.id)) || kindTitle(a).localeCompare(kindTitle(b)));
    return sorted.map((kind): Action => {
        const group = kindGroup(kind.id);
        return {
            id: kindActionId(kind.id),
            title: `Add ${kindTitle(kind)}`,
            group,
            path: [group],
            keywords: [...(shipped(kind) ? [] : [kind.id, kindPrefix(kind.id)]), ...(kind.plugin ? [kind.plugin.name, kind.plugin.vendor, 'plugin'] : []), ...(kind.comfyui && !shipped(kind) ? ['comfyui', 'workflow'] : []), ...kind.in.map((port) => port.name), ...kind.out.map((port) => port.name), 'add', 'node', 'create'],
            targets: ['global', 'canvasPoint', 'selection'],
            surfaces: on(kind) ? ['palette', 'menu'] : ['palette'],
            run: (ctx) => add(kind.id, ctx),
        };
    });
}
