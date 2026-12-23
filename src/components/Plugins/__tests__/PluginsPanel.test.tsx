import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { PluginsPanel } from '../PluginsPanel';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { getBindingSets } from '../../../keymap/registry';
import { useGraphStore } from '../../../store/graphStore';
import { browserActionWord, defaultBrowserFamilies, filterBrowserItems, type BrowserItem } from '../browserModel';

afterEach(cleanup);
const open = (context: 'browse' | 'pick' | 'insert' = 'browse') => act(() => { window.dispatchEvent(new CustomEvent('openjammer:open-browser', { detail: { context } })); });

describe('Browser contexts', () => {
    it('opens as the Browser and autofocuses search', () => { render(<PluginsPanel />); open(); expect(screen.getByRole('dialog', { name: 'Browser' })).toBeTruthy(); expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search plugins' })); });
    it('changes only action word and instrument defaults by context', () => { expect(browserActionWord('browse')).toBe('Add'); expect(browserActionWord('pick')).toBe('Use'); expect(browserActionWord('insert')).toBe('Insert'); expect(defaultBrowserFamilies('pick')).toEqual(['Keys', 'Synth', 'Drums', 'Sampler']); });
});

describe('Browser ranking', () => {
    const items: BrowserItem[] = [
        { id: 'host', name: 'Zebra', vendor: 'u-he', source: 'installed', family: 'Synth', declarationOrder: 0 },
        { id: 'built', name: 'Keys', vendor: 'OpenJammer', source: 'built-in', family: 'Keys', declarationOrder: 3 },
    ];
    it('puts built-ins before hosted results without alphabetizing', () => expect(filterBrowserItems(items, '', 'all', []).map((item) => item.id)).toEqual(['built', 'host']));
    it('ranks exact matches first', () => expect(filterBrowserItems(items, 'Zebra', 'all', [])[0]?.id).toBe('host'));
});

describe('the Browser shortcut on the core', () => {
    afterEach(() => {
        useCoreRuntime.setState({ binding: null, status: 'idle' });
        useGraphStore.setState({ selectedConnectionIds: new Set(), connections: new Map() });
    });

    it('opens to insert on the sound wire chosen when it is pressed', () => {
        const verb = { id: 'clap.com.acme.verb', dir: null, in: [{ name: 'audio', flow: 'stream', type: 'audio' }], out: [{ name: 'audio', flow: 'stream', type: 'audio' }], plugin: { format: 'clap', id: 'com.acme.verb', name: 'Big Verb', vendor: 'Acme', instrument: false, installed: true } };
        const session = { kinds: new Map([[verb.id, verb]]), on: () => () => {}, scan: async () => ({ ok: true, lines: [], reasons: [] }) };
        useCoreRuntime.setState({ binding: { session } as never, status: 'live' });
        render(<PluginsPanel />);
        // A sound wire is chosen after the panel was mounted, then the shortcut is pressed.
        act(() => useGraphStore.setState({ connections: new Map([['out.audio', { id: 'out.audio', type: 'audio' } as never]]), selectedConnectionIds: new Set(['out.audio']) }));
        const toggle = getBindingSets().find((set) => set.id === 'plugins-toggle-mounted')!.entries[0]!;
        act(() => void toggle.run(new KeyboardEvent('keydown')));
        expect(screen.getByRole('dialog', { name: 'Browser' })).toBeTruthy();
        expect(screen.getAllByRole('button', { name: 'Insert' }).length).toBeGreaterThan(0);
    });
});
