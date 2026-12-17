/**
 * The Bench on the core: a card for each plugin node the engine stopped
 * (`stopped <node> "<why>"`, and `plugins` saying `stopped`), in the Bench's
 * own words. Pure, so the words are tested without a page.
 */

import type { CorePlugin } from '../../core/coreLive';

/** A card for a plugin node the core stopped (`stopped <node> "<why>"`). */
export interface CoreBenchCard {
    node: string;
    pluginName: string;
    instrument: boolean;
    why: string;
}

/**
 * The Bench's words for a plugin the core stopped. The engine says why: a host
 * that ended (a crash) or one that stopped beating or giving back blocks (a
 * hang). Either way the node is out of the sound and the rest plays on.
 */
export function coreBenchCopy(card: CoreBenchCard): { title: string; message: string } {
    // The engine's words: `its plugin host hung: it stopped beating`, `its plugin hung: a block did not come back`.
    const hung = /hang|hung|beat|not given back|did not come back|answer/i.test(card.why);
    const effect = card.instrument ? 'It is silent' : 'Its sound passes straight through';
    return {
        title: hung ? `${card.pluginName} stopped answering.` : `${card.pluginName} crashed.`,
        message: `${effect}; the rest plays on. Restart gives it back its settings.${card.why ? ` ${sentence(card.why)}` : ''}`,
    };
}

/** What the engine said, as a sentence: `its host ended` -> `Its host ended.` */
export function sentence(said: string): string {
    const text = said.trim();
    if (!text) return '';
    const capital = text.charAt(0).toUpperCase() + text.slice(1);
    return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

/** The stopped plugin nodes of the served patch, as cards. */
export function coreBenchCards(plugins: Readonly<Record<string, CorePlugin>>, describe: (node: string, kind: string) => { name: string; instrument: boolean } | undefined): CoreBenchCard[] {
    return Object.values(plugins)
        .filter((plugin) => plugin.state === 'stopped')
        .map((plugin) => {
            const known = describe(plugin.node, plugin.kind);
            return { node: plugin.node, pluginName: known?.name || plugin.node, instrument: known?.instrument ?? false, why: plugin.said };
        });
}

