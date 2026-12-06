import { describe, expect, it } from 'vitest';
import type { CorePlugin } from '../../../core/coreLive';
import { coreBenchCards, coreBenchCopy } from '../coreBench';

const plugin = (node: string, state: CorePlugin['state'], said = ''): CorePlugin => ({ node, kind: `clap.test.${node}`, state, latency: 0, late: 0, editor: false, confined: true, said });

describe('the Bench on the core', () => {
    it('has a card for each stopped plugin node, named by its plugin', () => {
        const cards = coreBenchCards(
            { a: plugin('a', 'running'), b: plugin('b', 'stopped', 'its host ended (signal 6 (abort))'), c: plugin('c', 'missing') },
            (_node, kind) => (kind === 'clap.test.b' ? { name: 'Crash Test', instrument: false } : undefined),
        );
        expect(cards).toEqual([{ node: 'b', pluginName: 'Crash Test', instrument: false, why: 'its host ended (signal 6 (abort))' }]);
    });

    it('says a crash from a hang, and what the node does meanwhile', () => {
        expect(coreBenchCopy({ node: 'b', pluginName: 'Verb', instrument: false, why: 'its host ended' })).toEqual({
            title: 'Verb crashed.',
            message: 'Its sound passes straight through; the rest plays on. Restart gives it back its settings. Its host ended.',
        });
        const hung = coreBenchCopy({ node: 'b', pluginName: 'Synth', instrument: true, why: 'its host stopped beating' });
        expect(hung.title).toBe('Synth stopped answering.');
        expect(hung.message.startsWith('It is silent')).toBe(true);
        // A block the plugin kept past the stall, in the engine's own words, is a hang too.
        const stalled = coreBenchCopy({ node: 'b', pluginName: 'Verb', instrument: false, why: 'its plugin hung: a block did not come back in 2 s' });
        expect(stalled.title).toBe('Verb stopped answering.');
    });
});
