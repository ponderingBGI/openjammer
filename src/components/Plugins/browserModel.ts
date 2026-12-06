import type { HostedPluginDescriptor } from '../../engine/dynamicRegistry';
import type { PluginFamily } from '../../engine/pluginFamily';

export type BrowserContext = 'browse' | 'pick' | 'insert';
export type BrowserSource = 'all' | 'built-in' | 'installed';
export interface BrowserItem {
    id: string; name: string; vendor: string; family?: PluginFamily; format?: string; path?: string;
    source: 'built-in' | 'installed'; reliability?: string; descriptor?: HostedPluginDescriptor;
    declarationOrder: number; benched?: boolean;
    /**
     * Every family the item is in, for the family filter: an effect that is an
     * EQ and a reverb is found under Filter and under Space. `family`, the
     * first of them, is the one its chip shows. Absent, it is `family` alone.
     */
    families?: readonly PluginFamily[];
    /** On the core: the kind this item adds (`audio.filter`, `clap.<id>`). */
    coreKind?: string;
    /** On the core: what the kind takes and gives, for the row's detail. */
    detail?: string;
}
export function browserActionWord(context: BrowserContext): 'Add' | 'Use' | 'Insert' { return context === 'pick' ? 'Use' : context === 'insert' ? 'Insert' : 'Add'; }
/**
 * `pick` means "what voices this track", and a track's voice has to be something
 * that survives lowering into the song graph. Keyboards and MIDI inputs are
 * control sources and the `-visual` mirrors are structural: both are flattened
 * away by `emitOjGraph`, so binding a track to one would put the track straight
 * back into `conduct`'s `skipped` list — an unresolvable ref with a friendly
 * name on it, which is worse than the unbound state it replaced.
 *
 * Hosted VST3/CLAP plugins are absent for a different reason: `specToGraph`
 * builds song-graph nodes from CLOSED registry types and never carries a
 * `pluginId`, so a hosted instrument cannot voice a track yet. Offering one here
 * would be a button that says "Use" and does not.
 */
export function isBindableTrackVoice(definition: { type: string; category: string }): boolean {
    return definition.category === 'instruments' && !definition.type.endsWith('-visual');
}
/** Every family an item is in: `families`, else its one `family`. */
export function familiesOf(item: BrowserItem): readonly PluginFamily[] { return item.families ?? (item.family ? [item.family] : []); }
export function defaultBrowserFamilies(context: BrowserContext): PluginFamily[] { return context === 'pick' ? ['Keys', 'Synth', 'Drums', 'Sampler'] : []; }
function relevance(item: BrowserItem, query: string): number { const q = query.toLowerCase(); const name = item.name.toLowerCase(); if (!q) return 0; if (name === q) return 100; if (name.startsWith(q)) return 80; if (name.includes(q)) return 60; if (item.vendor.toLowerCase().includes(q)) return 40; if (item.family?.toLowerCase().includes(q)) return 30; if (item.format?.toLowerCase().includes(q)) return 20; return item.path?.toLowerCase().includes(q) ? 1 : -1; }
export function filterBrowserItems(items: readonly BrowserItem[], query: string, source: BrowserSource, families: readonly PluginFamily[]): BrowserItem[] { return items.filter((item) => source === 'all' || item.source === source).filter((item) => families.length === 0 || familiesOf(item).some((family) => families.includes(family))).map((item) => ({ item, score: relevance(item, query.trim()) })).filter(({ score }) => score >= 0).sort((a, b) => { if (query.trim() && a.score !== b.score) return b.score - a.score; if (a.item.benched !== b.item.benched) return a.item.benched ? 1 : -1; if (a.item.source !== b.item.source) return a.item.source === 'built-in' ? -1 : 1; if (a.item.source === 'built-in') return a.item.declarationOrder - b.item.declarationOrder; return a.item.vendor.localeCompare(b.item.vendor) || a.item.declarationOrder - b.item.declarationOrder; }).map(({ item }) => item); }
