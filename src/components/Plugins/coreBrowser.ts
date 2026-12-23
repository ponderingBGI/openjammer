/**
 * The Browser on the core: the kinds the engine has, built-in and plugin, as
 * the Browser's items. Pure, so the list, its families and the insert filter
 * are tested without a page.
 *
 * A plugin kind (`clap.<id>`, `vst3.<maker>.<name>`, `au.<maker>.<name>`) is
 * "installed": its family comes from the CLAP words the engine says it has
 * (a VST3's categories and an AU's type are put in them), as the old Browser
 * did, and its format is a chip. A plugin in two formats is two items, one
 * per format, so a person picks which one runs. Every other kind is
 * "built-in" and gets the family its name and what it does with sound say. A
 * plugin the patch keeps a copy of but that is not on this computer is not
 * offered: adding one would add a stub that makes no sound.
 */

import { isAddonOn } from '../../core/addons';
import { familiesFromClapFeatures, familyForBuiltIn, type PluginFamily } from '../../engine/pluginFamily';
import { isPluginParam } from '../../core/corePlugins';
import { categoryOf, kindTitle } from '../../core/projection';
import type { Kind } from '../../core/protocol';
import type { BrowserContext, BrowserItem } from './browserModel';

/** The item id of a kind. */
export const coreItemId = (kind: string) => `core:${kind}`;

/** Whether a kind can go on a sound wire: it takes a sound in and gives one out. */
export function goesOnAWire(kind: Kind): boolean {
    return kind.in.some((port) => port.flow === 'stream') && kind.out.some((port) => port.flow === 'stream');
}

/** Every family of a plugin kind: its CLAP features first, then what it is. */
export function pluginFamilies(kind: Kind): PluginFamily[] {
    const plugin = kind.plugin;
    if (!plugin) return [];
    const families = familiesFromClapFeatures(plugin.features);
    if (families.length > 0) return families;
    return plugin.instrument ? ['Synth'] : [];
}

/** The family a plugin kind's chip shows: the first of its families. */
export function pluginFamily(kind: Kind): PluginFamily | undefined {
    return pluginFamilies(kind)[0];
}

/**
 * The Browser's items for the engine's kinds. In the insert context only what
 * can go on a sound wire is offered.
 */
export function coreBrowserItems(kinds: Iterable<Kind>, context: BrowserContext): BrowserItem[] {
    const items: BrowserItem[] = [];
    let order = 0;
    for (const kind of kinds) {
        if (kind.plugin && !kind.plugin.installed) continue;
        if (context === 'insert' && !goesOnAWire(kind)) continue;
        const declarationOrder = order++;
        const off = kind.addon !== undefined && !isAddonOn(kind.addon);
        if (kind.plugin) {
            items.push({
                id: coreItemId(kind.id),
                name: kind.plugin.name || kindTitle(kind),
                vendor: kind.plugin.vendor || 'Unknown maker',
                family: pluginFamily(kind),
                families: pluginFamilies(kind),
                format: kind.plugin.format.toUpperCase(),
                source: 'installed',
                off,
                declarationOrder,
                coreKind: kind.id,
                detail: describeKind(kind),
            });
        } else {
            const name = kindTitle(kind);
            items.push({
                id: coreItemId(kind.id),
                name,
                vendor: 'OpenJammer',
                family: familyForBuiltIn(categoryOf(kind), `${name} ${kind.id}`),
                source: 'built-in',
                off,
                declarationOrder,
                coreKind: kind.id,
                detail: describeKind(kind),
            });
        }
    }
    return items;
}

/** One line on what a kind takes and gives, for an item's detail. */
export function describeKind(kind: Kind): string {
    const channels = (ports: Kind['in']) => {
        const stream = ports.find((port) => port.flow === 'stream');
        const formats = stream?.formats?.join('/');
        return stream ? (formats ? `${formats} ch` : 'sound') : null;
    };
    const ins = channels(kind.in);
    const outs = channels(kind.out);
    // A plugin's own parameters, not the inputs every plugin node has (`ramp`).
    const values = kind.plugin ? kind.in.filter(isPluginParam).length : kind.in.filter((port) => port.flow === 'value' && port.type === 'number').length;
    const notes = kind.in.some((port) => port.type === 'note');
    const parts = [
        ins || outs ? `${ins ?? 'no sound'} → ${outs ?? 'no sound'}` : null,
        notes ? 'takes notes' : null,
        // Exposed as ports, not all on the face: the face shows a few (`pluginFaceParams`).
        `${values} ${values === 1 ? 'param' : 'params'}${kind.in.some((port) => port.name === 'more') ? ' exposed, more inside' : ''}`,
        kind.id,
    ];
    return parts.filter(Boolean).join(' · ');
}
