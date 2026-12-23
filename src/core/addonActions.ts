/**
 * Add-ons in the palette: what is in can be taken out, by its name. What
 * brings nodes needs no action to come in, because picking one of its nodes
 * brings it (`kindActions.ts`); a plugin format or a part of the app does.
 */

import { addAddon, removeAddon, setAlways, type AddonsState } from './addons';
import { scanPlugins } from './corePlugins';
import type { Action } from '../store/commandRegistry';

const GROUP = 'Add-ons';

/** Add an add-on; one with a plugin format looks for the plugins right away. */
async function bringIn(id: string, plugins: boolean): Promise<void> {
    const added = await addAddon(id);
    if (added.ok && plugins) await scanPlugins();
}

export function addonActions({ addons, always }: AddonsState, inPage: boolean): Action[] {
    const actions = addons.flatMap((addon): Action[] => {
        const keywords = [addon.id, addon.says, 'add-on', 'plugin'];
        if (addon.stays) return [];
        if (addon.on) return [{ id: `addon.remove.${addon.id}`, title: `Take out ${addon.title}`, group: GROUP, keywords: [...keywords, 'remove'], targets: ['global'], surfaces: ['palette'], run: () => void removeAddon(addon.id) }];
        const itself = addon.surface !== null || addon.plugins.length > 0;
        if (!itself || (inPage && addon.desktop)) return [];
        return [{ id: `addon.add.${addon.id}`, title: `Add ${addon.title}`, group: GROUP, keywords: [...keywords, 'install'], targets: ['global'], surfaces: ['palette'], run: () => void bringIn(addon.id, addon.plugins.length > 0) }];
    });
    if (always) actions.push({ id: 'addon.ask', title: 'Ask before adding', group: GROUP, keywords: ['always', 'add-on', 'drop', 'file'], targets: ['global'], surfaces: ['palette'], run: () => void setAlways(false) });
    return actions;
}
