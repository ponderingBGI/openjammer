/**
 * Add-ons in the ask field: what is in can be taken out, by its name. What
 * brings nodes needs no action to come in, because picking one of its nodes
 * brings it (`kindActions.ts`); a plugin format or a part of the app does.
 */

import { addAddon, removeAddon, setAlways, type AddonsState } from './addons';
import { lookForPlugins } from './corePlugins';
import type { CoreScan } from './CoreSession';
import type { Action } from '../store/commandRegistry';

const GROUP = 'Add-ons';

const action = (id: string, title: string, keywords: string[], run: () => Promise<unknown>): Action => ({ id, title, group: GROUP, keywords, targets: ['global'], surfaces: ['palette'], run: () => void run() });

export function addonActions({ addons, always }: AddonsState, inPage: boolean, leftOut: CoreScan['leftOut'] = []): Action[] {
    const actions = addons.flatMap((addon): Action[] => {
        const keywords = [addon.id, addon.says, 'add-on', 'plugin'];
        if (addon.stays) return [];
        if (addon.on) return [action(`addon.remove.${addon.id}`, `Take out ${addon.title}`, [...keywords, 'remove'], () => removeAddon(addon.id))];
        const itself = addon.surface !== null || addon.plugins.length > 0;
        if (!itself || (inPage && addon.desktop)) return [];
        return [action(`addon.add.${addon.id}`, `Add ${addon.title}`, [...keywords, 'install'], () => addAddon(addon.id))];
    });
    if (always) actions.push(action('addon.ask', 'Ask before adding', ['always', 'add-on', 'drop', 'file'], () => setAlways(false)));
    if (!inPage && addons.some((addon) => addon.on && addon.plugins.length > 0)) {
        const keywords = ['plugin', 'scan', 'installed'];
        actions.push(action('plugins.look', 'Look for plugins', keywords, () => lookForPlugins()));
        if (leftOut.length) actions.push(action('plugins.retry', 'Try left-out plugins again', [...keywords, 'crashed', 'retry'], () => lookForPlugins('all')));
    }
    return actions;
}
