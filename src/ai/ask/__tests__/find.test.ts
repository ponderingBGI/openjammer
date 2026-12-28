/** The search of the app, as an assistant and the command line have it: what a person finds with the same words. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAppCommands, projectCommands } from '../../../components/Ask/useCommandSources';
import { songCommands } from '../../../components/Ask/songCommands';
import { settingActions } from '../../../components/Settings/settings';
import type { CoreGraphBinding } from '../../../core/coreGraph';
import { kindActions } from '../../../core/kindActions';
import type { Kind } from '../../../core/protocol';
import { _resetForTests, registerAll, type Action } from '../../../store/commandRegistry';
import { useFolderStore } from '../../../store/folderStore';
import { runFind, THEIRS } from '../find';

const binding = { idle: async () => {}, session: { blobs: async () => [], patch: { nodes: new Map() }, kinds: new Map() } } as unknown as CoreGraphBinding;
const say = async (words: string, take?: string) => runFind(binding, { words, take });
const done = vi.fn();

beforeEach(() => {
    done.mockClear();
    registerAll([
        ...kindActions(['instrument.trumpet', 'instrument.brass', 'audio.reverb'].map((id) => ({ id, in: [], out: [] }) as unknown as Kind), () => {}),
        ...settingActions(),
        { id: 'canvas.tidy', title: 'Tidy up', group: 'Canvas', targets: ['global'], run: done },
        { id: 'edit.undo', title: 'Undo', group: 'Song', targets: ['global'], run: done },
    ]);
});
afterEach(() => _resetForTests());

describe('the search', () => {
    it('says what groups there are, and what the words find, each by what the other tools know it by', async () => {
        expect((await runFind(binding, {})).summary).toMatch(/^instruments: .*brass/m);
        expect((await say('trumpets')).summary).toMatch(/^instrument\.trumpet {3}Trumpet/);
        expect((await say('settings')).summary).toMatch(/^in-time {3}Snap to the beat {3}\(off\)$/m);
        expect((await say('zither')).summary).toContain('Nothing is called zither');
    });

    it('does what a press would, and says where that is not for it', async () => {
        expect(await say('tidy', 'canvas.tidy')).toEqual({ ok: true, summary: 'Done: Tidy up.' });
        expect(done).toHaveBeenCalledTimes(1);
        expect(await say('undo', 'Undo')).toMatchObject({ ok: false, summary: expect.stringContaining('take back what they did') });
        expect(await say('trumpets', 'instrument.trumpet')).toMatchObject({ ok: false, summary: expect.stringContaining('node my_name instrument.trumpet') });
        expect(await say('settings', 'in-time')).toMatchObject({ ok: false, summary: expect.stringContaining('`settings`') });
        expect(await say('tidy', 'nothing')).toMatchObject({ ok: false });
        expect(done).toHaveBeenCalledTimes(1);
    });

    it('leaves to them only what there is', () => {
        const all = [...buildAppCommands(), ...songCommands(), ...projectCommands([], []), { id: 'addon', title: 'Take out Colour', group: 'Add-ons' }] as Action[];
        for (const { of, why } of THEIRS) expect(all.some(of), why).toBe(true);
    });

    it('finds folder sounds across repeated queries and reflects folder and tag edits immediately', async () => {
        useFolderStore.setState({
            folders: {
                vault: {
                    id: 'vault',
                    name: 'Vault',
                    place: { files: 'none' },
                    sounds: [
                        { path: 'Pads/Warm Cloud.wav', size: 1000, modified: 1, seconds: 4, bpm: 120, key: 'Am' },
                        { path: 'Drums/Tight Kick.wav', size: 1000, modified: 1, seconds: 0.5 },
                    ],
                },
            },
            said: {},
        });
        expect((await say('warm cloud')).summary).toContain('Warm Cloud');
        expect((await say('tight kick')).summary).toContain('Tight Kick');

        // Updating `said` must invalidate the cached shelf rows immediately.
        useFolderStore.setState({ said: { 'vault/Pads/Warm Cloud.wav': { name: 'Velvet Pad', more: ['lush'] } } });
        expect((await say('velvet pad')).summary).toContain('Velvet Pad');
        useFolderStore.setState({ folders: {}, said: {} });
    });
});
