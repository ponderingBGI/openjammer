import { afterEach, describe, expect, it } from 'vitest';
import type { CoreSession, PluginSound } from '../CoreSession';
import { attachPluginSounds, soundAfter, soundsSaid, usePluginSounds } from '../pluginSounds';

const sound = (kind: string, name: string, words: string): PluginSound => ({ kind, name, words, file: name, key: '' });
const SOUNDS = [
    sound('surge', 'Warm Silicon Gel', 'Pads Emu'),
    sound('surge', 'Warm Pad', 'Pads Emu'),
    sound('surge', 'Warmbo', 'Pads Emu'),
    sound('surge', 'Planet Surge', 'FX Kinsey'),
    sound('surge', 'Deep One', 'Basses Emu'),
    sound('gone', 'Warm Pad', 'Pads'),
];
const titleOf = (kind: string) => ({ surge: 'Surge XT' })[kind];
const said = (words: string, whole = false) => soundsSaid(words, { most: 5, whole, titleOf }).map(({ sound: { name } }) => name);

describe('sounds said by what they are', () => {
    let stop = () => {};
    afterEach(() => {
        stop();
        window.history.replaceState(null, '', '/');
    });
    const here = async () => {
        window.history.replaceState(null, '', '/?core=1');
        stop = attachPluginSounds({ status: 'live', on: () => () => {}, pluginSounds: async () => SOUNDS } as unknown as CoreSession);
        await Promise.resolve();
        await Promise.resolve();
    };

    it('puts the one called so first, then those that are such, and none of a plugin that is not here', async () => {
        await here();
        expect(said('a warm pad')).toEqual(['Warm Pad', 'Warm Silicon Gel', 'Warmbo']);
        expect(soundsSaid('warm pad', { most: 1, whole: false, titleOf })).toHaveLength(1);
    });

    it('beside other commands has only those with every word whole', async () => {
        await here();
        expect(said('warm pad', true)).toEqual(['Warm Pad', 'Warm Silicon Gel']);
        expect(said('war', true)).toEqual([]);
    });

    it('takes the name of the plugin for whose sound it is, and alone for no more than a name', async () => {
        await here();
        expect(said('surge bass', true)).toEqual(['Deep One']);
        expect(said('surge pad', true)).toEqual(['Warm Pad', 'Warmbo', 'Warm Silicon Gel']);
        expect(said('surge')).toEqual(['Planet Surge']);
        expect(said('pa')).toEqual([]);
    });

    it('goes from one to the next in the plugin that has it, and round', async () => {
        await here();
        const after = (name: string, by: 1 | -1, alike?: boolean) => soundAfter('lead', 'surge', name, by, alike)?.name;
        expect(after('Warm Pad', 1)).toBe('Warmbo');
        expect(after('Warm Pad', -1)).toBe('Warm Silicon Gel');
        expect(after('Deep One', 1)).toBe('Warm Silicon Gel');
        // A card with a name of its person's begins at the first, or at the last.
        expect([after('My lead', 1), after('My lead', -1)]).toEqual(['Warm Silicon Gel', 'Deep One']);
        // Another pad is a pad; the only bass has no other.
        expect(after('Warmbo', 1, true)).toBe('Warm Silicon Gel');
        expect(after('Deep One', 1, true)).toBeUndefined();
        expect(soundAfter('lead', 'gone', 'Warm Pad', 1)).toBeUndefined();
    });

    it('has none left once the engine is gone', async () => {
        await here();
        stop();
        expect(usePluginSounds.getState().sounds).toEqual([]);
    });
});
