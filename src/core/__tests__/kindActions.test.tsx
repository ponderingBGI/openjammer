/**
 * Adding on the core: the engine's kinds as Actions, grouped by the kind id's
 * prefix, offered where a hand points and found by name in the same field.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Position } from '../../engine/types';

vi.mock('../../store/canvasStore', () => ({
    useCanvasStore: Object.assign(
        (selector: (s: { screenToCanvas: (p: Position) => Position }) => unknown) => selector({ screenToCanvas: (p: Position) => p }),
        { getState: () => ({ screenToCanvas: (p: Position) => p }) },
    ),
}));

import { firstCommands } from '../../components/Ask/commands';
import { buildMenuCtx } from '../../store/actionContext';
import { _resetForTests, registerAll, searchCommands } from '../../store/commandRegistry';
import { JOINT_KINDS } from '../joins';
import { kindActionId, kindActions, kindGroup } from '../kindActions';
import { parseKind, type Kind } from '../protocol';

const kinds: Kind[] = (JSON.parse(readFileSync(join(__dirname, 'fixtures/kinds.json'), 'utf8')) as unknown[])
    .map((raw) => parseKind(JSON.stringify(raw)))
    .filter((kind): kind is Kind => kind !== null);

afterEach(() => {
    _resetForTests();
});

describe('kind actions', () => {
    it('groups by the id prefix, in a fixed order, sorted by name within a group', () => {
        const actions = kindActions(kinds, () => {});
        // What adds up two cables in one socket is no card to pick.
        expect(kinds.map((kind) => kindActionId(kind.id)).filter((id) => !actions.some((action) => action.id === id))).toEqual([kindActionId('audio.mix'), kindActionId('note.mix')]);
        const groups = [...new Set(actions.map((a) => a.group))];
        // A family the table does not know (the song's `timeline.track`) comes last, its prefix title-cased.
        expect(groups).toEqual(['Sound', 'Play', 'Notes', 'Control', 'Text', 'Colour', 'Picture', 'Timeline']);
        expect(actions.filter((a) => a.group === 'Play').map((a) => a.title)).toEqual(['Add Keys', 'Add MIDI in']);
        const sound = actions.filter((a) => a.group === 'Sound').map((a) => a.title);
        expect(sound).toEqual([...sound].sort());
        expect(actions.find((a) => a.id === kindActionId('audio.filter'))).toMatchObject({ title: 'Add Filter', group: 'Sound', surfaces: ['palette', 'menu'] });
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

    it('fills what the canvas offers where a hand points, and the kind is added there', () => {
        const add = vi.fn();
        registerAll(kindActions(kinds, add));
        const ctx = buildMenuCtx({ point: { x: 120, y: 80 } });
        const offered = firstCommands(ctx).map(({ action }) => action);
        expect(offered).toHaveLength(kinds.length - JOINT_KINDS.size);
        offered.find((action) => action.title === 'Add Filter')!.run(ctx);
        expect(add).toHaveBeenCalledWith('audio.filter', expect.objectContaining({ point: { x: 120, y: 80 } }));
    });
});
