/** Taking out a plugin this app installed (`oursPlugins.ts`), with a fake app. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const looked = vi.hoisted(() => ({ findPlugins: vi.fn(async () => undefined) }));
vi.mock('../corePlugins', async (original) => ({ ...(await original<typeof import('../corePlugins')>()), ...looked }));
const said = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast: said }));

import { fittingCommands } from '../../components/Ask/commands';
import { buildPaletteCtx } from '../../store/actionContext';
import { _resetForTests, registerAll, unregister } from '../../store/commandRegistry';
import { usePaletteLearningStore } from '../../store/paletteLearningStore';
import type { DesktopBridge } from '../desktopBridge';
import { takeOut, takeOutActions } from '../oursPlugins';
import type { Kind } from '../protocol';

const kind = (id: string, name: string) => [id, { id, in: [], out: [], plugin: { format: 'clap', name } } as unknown as Kind] as const;
const KINDS = new Map([kind('clap.surge', 'Surge XT'), kind('clap.hall', 'Hall'), kind('clap.room', 'Room')]);
const SURGE = { file: '/home/a/.clap/surge_xt.clap', kinds: ['clap.surge'], in: 'Surge XT' };
const EFFECTS = { file: '/home/a/.clap/fx.clap', kinds: ['clap.fx'], in: 'Surge XT' };
const PACK = { file: 'C:\\clap\\Reverb Pack.clap', kinds: ['clap.hall', 'clap.room'], in: '' };
const HALL = { file: '/home/a/.clap/h.clap', kinds: ['clap.hall'], in: '' };

beforeEach(() => {
    _resetForTests();
    usePaletteLearningStore.getState().resetAll();
    looked.findPlugins.mockClear();
    said.error.mockClear();
});

describe('a plugin this app installed', () => {
    it('is taken out by its name with what it came with, and by its file where that holds several', () => {
        const out = vi.fn();
        const actions = takeOutActions([SURGE, EFFECTS, PACK, HALL], KINDS, out);
        expect(actions.map(({ title }) => title)).toEqual(['Take out Surge XT', 'Take out Reverb Pack', 'Take out Hall']);
        registerAll(actions);
        const fitting = (words: string) => fittingCommands(words, buildPaletteCtx()).map(({ action, named }) => [action.title, named]);
        for (const words of ['take out surge', 'take out surge xt', 'uninstall surge']) expect(fitting(words), words).toEqual([['Take out Surge XT', true]]);
        // Its name alone means the plugin: taking it out comes after that, and Enter never does it, however often it was picked so.
        const add = { id: 'node.add.clap.surge', title: 'Add Surge XT', group: 'Instruments', kind: 'clap.surge', plays: true, keywords: [], targets: ['global' as const], surfaces: ['palette' as const], run: vi.fn() };
        const listed = [['Take out Surge XT', false]];
        expect(fitting('surge xt')).toEqual(listed);
        registerAll([add]);
        for (let times = 0; times < 3; times++) {
            for (const words of ['surge xt', 'surge', 'surg']) expect(fitting(words), `${words} ${times}`).toEqual([['Add Surge XT', true], ...listed]);
            for (const words of ['surge xt', 'surge']) usePaletteLearningStore.getState().recordPick(actions[0]!.id, buildPaletteCtx(), words);
        }
        unregister(add.id);
        expect(fitting('surge xt')).toEqual(listed);
        actions[0]!.run(buildPaletteCtx());
        expect(out).toHaveBeenCalledWith(SURGE, 'Surge XT');
    });

    it('is looked for again once it is out, stays after a no, and says why when it could not go', async () => {
        const app = (invoke: () => Promise<unknown>) => ({ invoke } as unknown as DesktopBridge);
        await takeOut(app(async () => false), SURGE, 'Surge XT');
        expect(looked.findPlugins).not.toHaveBeenCalled();
        await takeOut(app(async () => true), SURGE, 'Surge XT');
        expect(looked.findPlugins).toHaveBeenCalledTimes(1);
        await takeOut(app(() => Promise.reject(new Error('it was changed since\nmore'))), SURGE, 'Surge XT');
        expect(said.error).toHaveBeenCalledWith('Surge XT: it was changed since');
    });
});
