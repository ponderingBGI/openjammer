/**
 * Plugins dropped on the canvas: each a file (`Dexed.clap`), or on some systems
 * a folder that is one (`Dexed.vst3`). The desktop app installs them, after one
 * yes in the system's own dialog (`core_install_plugins`): a page has their bytes
 * and nothing else, and a plugin is a program, so no page answers for the person.
 * A download often has one plugin in several formats or for several systems:
 * the first that this computer takes is installed.
 */

import type { Dropped } from '../utils/droppedFiles';
import { addAddon } from './addons';
import type { CoreGraphBinding } from './coreGraph';
import { findPlugins } from './corePlugins';
import type { DesktopBridge } from './desktopBridge';
import type { Addon, Kind } from './protocol';

export interface DroppedPlugin {
    /** Named as the plugin is; one that is a folder has no bytes of its own. */
    file: File;
    /** The add-on that plays its format. */
    addon: Addon;
    /** Its files, each at its path from the plugin's own name on. */
    parts: Dropped[];
}

/** The format taken first, where a plugin came in more than one. */
const FIRST = ['clap', 'vst3', 'au'];

/** What a file came in: the folder or the zip that was dropped, none for one by itself. */
export const cameIn = (path: string): string | null => (path.includes('/') ? path.slice(0, path.indexOf('/')) : null);

/**
 * The plugins among dropped files, each with the others it came as, and the
 * files that belong to none. What lies beside a plugin in the folder or the zip
 * it came in (a manual, a picture, presets) is the plugin's.
 */
export function pluginsIn(dropped: readonly Dropped[], addons: readonly Addon[]): { plugins: DroppedPlugin[][]; rest: Dropped[] } {
    const formats = addons.flatMap((addon) => addon.opens.filter(({ into }) => into === 'plugin').map(({ ending }) => ({ addon, ending })));
    const plugins = new Map<string, DroppedPlugin>();
    const rest: Dropped[] = [];
    for (const { path, file } of dropped) {
        const steps = path.split('/');
        const at = steps.findIndex((step) => formats.some(({ ending }) => step.toLowerCase().endsWith(ending)));
        if (at < 0) {
            rest.push({ path, file });
            continue;
        }
        const name = steps[at]!;
        const where = steps.slice(0, at + 1).join('/');
        const plugin = plugins.get(where) ?? { file: at === steps.length - 1 ? file : new File([], name), addon: formats.find(({ ending }) => name.toLowerCase().endsWith(ending))!.addon, parts: [] };
        plugin.parts.push({ path: steps.slice(at).join('/'), file });
        plugins.set(where, plugin);
    }
    const same = new Map<string, DroppedPlugin[]>();
    const homes = new Set<string | null>();
    for (const [where, plugin] of plugins) {
        const home = cameIn(where);
        homes.add(home);
        const name = `${home ?? ''}/${plugin.file.name.replace(/\.[^.]+$/, '').toLowerCase()}`;
        same.set(name, [...(same.get(name) ?? []), plugin]);
    }
    homes.delete(null);
    const rank = ({ addon }: DroppedPlugin) => FIRST.indexOf(addon.plugins[0] ?? '');
    return { plugins: [...same.values()].map((as) => as.sort((a, b) => rank(a) - rank(b))), rest: rest.filter(({ path }) => !homes.has(cameIn(path))) };
}

/** Plugins as the app reads them: the length of a list (four bytes, the lowest first), the list (each plugin, each way it came, its paths and sizes), then the bytes. */
export async function packed(plugins: ReadonlyArray<readonly DroppedPlugin[]>): Promise<Uint8Array> {
    const list = new TextEncoder().encode(JSON.stringify(plugins.map((as) => as.map(({ parts }) => parts.map(({ path, file }) => [path, file.size])))));
    const length = new DataView(new ArrayBuffer(4));
    length.setUint32(0, list.length, true);
    return new Uint8Array(await new Blob([length, list, ...plugins.flat().flatMap(({ parts }) => parts.map(({ file }) => file))]).arrayBuffer());
}

/** What became of plugins: the kinds the engine has of them now, and by name why others are not there. A no of the person's is neither. */
export interface PluginsInstalled {
    kinds: Kind[];
    refused: Array<[name: string, why: string]>;
}

/** The app's sentence; what follows it is for a log. */
const sentence = (why: string) => why.split('\n')[0]!;

/** The app's answer to an install: the kinds that came of it, and what it did not install, with why. */
interface Said {
    kinds: string[];
    refused: Array<[name: string, why: string]>;
}

/**
 * Have the app install plugins, bring the add-on that plays their format, and
 * wait until the engine has their kinds. `names` is what they are called when
 * none of it works.
 */
export async function installed(binding: CoreGraphBinding, asked: Promise<Said>, names: readonly string[], addons: readonly Addon[]): Promise<PluginsInstalled> {
    const none = (why: string): PluginsInstalled => ({ kinds: [], refused: names.map((name) => [name, sentence(why)]) });
    const done = await asked.catch((error: unknown) => String(error instanceof Error ? error.message : error));
    if (typeof done === 'string') return none(done);
    const refused = done.refused.map(([name, why]): [string, string] => [name, sentence(why)]);
    if (!done.kinds.length) return { kinds: [], refused };
    for (const addon of addons) {
        if (addon.on || !done.kinds.some((id) => addon.plugins.some((format) => id.startsWith(`${format}.`)))) continue;
        const added = await addAddon(addon.id);
        if (!added.ok) return none(added.reasons[0] ?? 'the engine refused its format');
    }
    const found = () => done.kinds.flatMap((id) => binding.session.kinds.get(id) ?? []);
    await findPlugins();
    // A look that was under way already may have passed their place before they were there.
    if (found().length < done.kinds.length) await findPlugins();
    return found().length ? { kinds: found(), refused } : none('it is installed, but the engine does not find it');
}

/** Install dropped plugins after one yes for all of them. Of the ways a plugin came, the app takes the first that can run here. */
export function installPlugins(binding: CoreGraphBinding, plugins: ReadonlyArray<readonly DroppedPlugin[]>, bridge: DesktopBridge): Promise<PluginsInstalled> {
    const asked = packed(plugins).then((sent) => bridge.invoke<Said>('core_install_plugins', sent));
    return installed(binding, asked, plugins.map(([first]) => first!.file.name), [...new Set(plugins.flat().map(({ addon }) => addon))]);
}

/** What finds these plugins in the one field: the maker they share, else how all their names begin, else the first of them. */
export function wordsFor(kinds: readonly Kind[]): string {
    const plugins = kinds.flatMap(({ plugin }) => plugin ?? []);
    const [first] = plugins;
    if (!first) return '';
    if (first.vendor && plugins.every(({ vendor }) => vendor === first.vendor)) return first.vendor;
    const words = first.name.split(' ');
    const alike = words.findIndex((word, n) => plugins.some(({ name }) => name.split(' ')[n] !== word));
    return (alike > 0 ? words.slice(0, alike) : words).join(' ');
}
