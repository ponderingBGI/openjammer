import { describe, expect, it } from 'vitest';
import type { Kind } from '../../../core/protocol';
import { filterBrowserItems } from '../browserModel';
import { coreBrowserItems, describeKind, goesOnAWire, pluginFamily } from '../coreBrowser';

const stream = (name: string, formats?: string[]) => ({ name, flow: 'stream' as const, type: 'audio', ...(formats ? { formats } : {}) });
const value = (name: string) => ({ name, flow: 'value' as const, type: 'number', default: 0, min: 0, max: 1 });

const filter: Kind = { id: 'audio.filter', dir: null, in: [stream('audio'), value('cutoff')], out: [stream('audio')] };
const lfo: Kind = { id: 'ctl.lfo', dir: null, in: [value('rate')], out: [{ name: 'value', flow: 'value', type: 'number' }] };
const verb: Kind = {
    id: 'clap.com.acme.verb', dir: null, in: [stream('audio', ['2']), { name: 'state', flow: 'value', type: 'bytes' }, value('mix'), value('ramp'), { name: 'more', flow: 'value', type: 'text' }], out: [stream('audio', ['2'])],
    plugin: { format: 'clap', id: 'com.acme.verb', name: 'Big Verb', vendor: 'Acme', instrument: false, installed: true, features: ['audio-effect', 'reverb', 'stereo'] },
};
const synth: Kind = {
    id: 'clap.com.acme.synth', dir: null, in: [{ name: 'notes', flow: 'event', type: 'note' }, value('level'), value('ramp')], out: [stream('audio', ['1'])],
    plugin: { format: 'clap', id: 'com.acme.synth', name: 'Tiny Synth', vendor: 'Acme', instrument: true, installed: true },
};
const gone: Kind = { ...verb, id: 'clap.com.acme.gone', plugin: { ...verb.plugin!, name: 'Gone', installed: false } };

describe('the Browser on the core', () => {
    it('lists built-in kinds and installed plugins, never a plugin that is missing here', () => {
        const items = coreBrowserItems([filter, lfo, verb, synth, gone], 'browse');
        expect(items.map((item) => [item.name, item.source, item.coreKind])).toEqual([
            ['Filter', 'built-in', 'audio.filter'],
            ['Lfo', 'built-in', 'ctl.lfo'],
            ['Big Verb', 'installed', 'clap.com.acme.verb'],
            ['Tiny Synth', 'installed', 'clap.com.acme.synth'],
        ]);
        expect(items.find((item) => item.coreKind === 'clap.com.acme.verb')).toMatchObject({ vendor: 'Acme', format: 'CLAP', family: 'Space' });
    });

    it('takes a plugin family from its CLAP features, and an instrument without one is a synth', () => {
        expect(pluginFamily(verb)).toBe('Space');
        expect(pluginFamily(synth)).toBe('Synth');
        expect(pluginFamily({ ...verb, plugin: { ...verb.plugin!, features: ['audio-effect', 'stereo'] } })).toBeUndefined();
        expect(coreBrowserItems([filter], 'browse')[0]!.family).toBe('Filter');
    });

    it('finds an EQ that is also a reverb under Filter and under Space', () => {
        const eqVerb = { ...verb, plugin: { ...verb.plugin!, features: ['audio-effect', 'equalizer', 'reverb'] } };
        const items = coreBrowserItems([eqVerb], 'browse');
        expect(items[0]).toMatchObject({ family: 'Filter', families: ['Filter', 'Space'] });
        expect(filterBrowserItems(items, '', 'all', ['Space']).map((item) => item.coreKind)).toEqual(['clap.com.acme.verb']);
        expect(filterBrowserItems(items, '', 'all', ['Filter']).map((item) => item.coreKind)).toEqual(['clap.com.acme.verb']);
        expect(filterBrowserItems(items, '', 'all', ['Drive'])).toEqual([]);
    });

    it('offers only what goes on a sound wire when it inserts on one', () => {
        expect(goesOnAWire(verb)).toBe(true);
        expect(goesOnAWire(synth)).toBe(false);
        expect(coreBrowserItems([filter, lfo, verb, synth], 'insert').map((item) => item.coreKind)).toEqual(['audio.filter', 'clap.com.acme.verb']);
    });

    it('is searched and filtered like the old list', () => {
        const items = coreBrowserItems([filter, lfo, verb, synth], 'browse');
        expect(filterBrowserItems(items, 'acme', 'all', []).map((item) => item.name)).toEqual(['Big Verb', 'Tiny Synth']);
        expect(filterBrowserItems(items, '', 'installed', ['Synth']).map((item) => item.name)).toEqual(['Tiny Synth']);
    });

    it('says what a kind takes and gives', () => {
        expect(describeKind(verb)).toBe('2 ch → 2 ch · 1 param exposed, more inside · clap.com.acme.verb');
        expect(describeKind(synth)).toBe('no sound → 1 ch · takes notes · 1 param · clap.com.acme.synth');
        // Every plugin kind has `ramp`; it is the node's, not the plugin's. A built-in counts each number it takes.
        expect(describeKind(filter)).toBe('sound → sound · 1 param · audio.filter');
    });

    it('lists a VST3 and an AU as plugins with their format, and a plugin in two formats twice', () => {
        const vst3: Kind = {
            ...synth, id: 'vst3.acme.tiny-synth',
            plugin: { format: 'vst3', id: 'acme.tiny-synth', name: 'Tiny Synth', vendor: 'Acme', instrument: true, installed: true, features: ['instrument', 'synthesizer'] },
        };
        const eq: Kind = {
            ...verb, id: 'au.acme.eq',
            plugin: { format: 'au', id: 'acme.eq', name: 'Eq', vendor: 'Acme', instrument: false, installed: true, features: ['audio-effect', 'equalizer'] },
        };
        const items = coreBrowserItems([synth, vst3, eq], 'browse');
        expect(items.map((item) => [item.name, item.format, item.family])).toEqual([
            ['Tiny Synth', 'CLAP', 'Synth'],
            ['Tiny Synth', 'VST3', 'Synth'],
            ['Eq', 'AU', 'Filter'],
        ]);
        expect(filterBrowserItems(items, 'vst3', 'all', []).map((item) => item.coreKind)).toEqual(['vst3.acme.tiny-synth']);
    });
});
