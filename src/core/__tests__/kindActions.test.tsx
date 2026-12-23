/**
 * The add-node menu on the core: the engine's kinds as Actions, grouped by the
 * kind id's prefix, rendered by the existing right-click menu and searchable
 * through the same registry the palette reads.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DESKTOP_CAPABILITIES } from '../../engine/capabilities';
import type { Position } from '../../engine/types';

vi.mock('../../engine/capabilities', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../engine/capabilities')>()),
    platformCapabilities: () => DESKTOP_CAPABILITIES,
}));
vi.mock('../../store/canvasStore', () => ({
    useCanvasStore: Object.assign(
        (selector: (s: { screenToCanvas: (p: Position) => Position }) => unknown) => selector({ screenToCanvas: (p: Position) => p }),
        { getState: () => ({ screenToCanvas: (p: Position) => p }) },
    ),
}));

import { ContextMenu } from '../../components/Canvas/ContextMenu';
import { _resetForTests, registerAll, searchCommands } from '../../store/commandRegistry';
import { kindActionId, kindActions, kindGroup } from '../kindActions';
import { parseKind, type Kind } from '../protocol';

const kinds: Kind[] = (JSON.parse(readFileSync(join(__dirname, 'fixtures/kinds.json'), 'utf8')) as unknown[])
    .map((raw) => parseKind(JSON.stringify(raw)))
    .filter((kind): kind is Kind => kind !== null);

afterEach(() => {
    cleanup();
    _resetForTests();
});

describe('kind actions', () => {
    it('groups by the id prefix, in a fixed order, sorted by name within a group', () => {
        const actions = kindActions(kinds, () => {});
        expect(actions).toHaveLength(kinds.length);
        const groups = [...new Set(actions.map((a) => a.group))];
        // A family the table does not know (the song's `timeline.track`) comes last, its prefix title-cased.
        expect(groups).toEqual(['Sound', 'Play', 'Notes', 'Control', 'Text', 'Colour', 'Picture', 'Timeline']);
        expect(actions.filter((a) => a.group === 'Play').map((a) => a.title)).toEqual(['Add Keys in', 'Add MIDI in']);
        const sound = actions.filter((a) => a.group === 'Sound').map((a) => a.title);
        expect(sound).toEqual([...sound].sort());
        expect(actions.find((a) => a.id === kindActionId('audio.filter'))).toMatchObject({ title: 'Add Filter', path: ['Sound'], surfaces: ['palette', 'menu'] });
        expect(kindGroup('synth.fm')).toBe('Synth');
    });

    it('lists the plugins of every format in one group, sorted by name', () => {
        const plugin = (id: string, format: string, name: string): Kind => ({
            id, dir: null, in: [], out: [],
            plugin: { format, id: id.slice(format.length + 1), name, vendor: 'Acme', instrument: false, installed: true },
        });
        const actions = kindActions([plugin('vst3.acme.zed', 'vst3', 'Zed'), plugin('clap.com.acme.mid', 'clap', 'Mid'), plugin('au.acme.alpha', 'au', 'Alpha'), ...kinds], () => {});
        const plugins = actions.filter((a) => a.group === 'Plugins');
        expect(plugins.map((a) => a.title)).toEqual(['Add Alpha', 'Add Mid', 'Add Zed']);
        // After every group the table knows; only a family it does not know comes later.
        expect(actions.filter((a) => a.group !== 'Timeline').at(-1)!.group).toBe('Plugins');
        expect(actions.at(-1)!.group).toBe('Timeline');
        expect(kindGroup('vst3.acme.zed')).toBe('Plugins');
        expect(kindGroup('au.acme.alpha')).toBe('Plugins');
    });

    it('is found by the kind id and its ports, like the palette searches', () => {
        registerAll(kindActions(kinds, () => {}));
        expect(searchCommands('audio.reverb').map((a) => a.id)).toEqual([kindActionId('audio.reverb')]);
        expect(searchCommands('cutoff').map((a) => a.id)).toContain(kindActionId('audio.lowpass'));
    });

    it('fills the right-click menu, and a row adds that kind where the menu opened', () => {
        const add = vi.fn();
        registerAll(kindActions(kinds, add));
        render(<ContextMenu position={{ x: 120, y: 80 }} onClose={() => {}} />);
        const menu = screen.getByRole('menu', { name: 'Canvas menu' });
        const sound = within(menu).getAllByRole('menuitem').find((row) => row.textContent?.startsWith('Sound'))!;
        fireEvent.click(sound);
        const submenu = screen.getByRole('menu', { name: 'Sound' });
        fireEvent.click(within(submenu).getByRole('menuitem', { name: 'Add Filter' }));
        expect(add).toHaveBeenCalledWith('audio.filter', expect.objectContaining({ point: { x: 120, y: 80 } }));
    });
});
