/** Every setting, as an assistant and the command line have it: out of the one place they are said. */

import { beforeEach, describe, expect, it } from 'vitest';
import { allSettings } from '../../../components/Settings/settings';
import { useSettingsPanel } from '../../../components/Settings/settingsOpen';
import { useInTime } from '../../../song/inTime';
import { useAudioStore } from '../../../store/audioStore';
import { useKeybindingsStore } from '../../../store/keybindingsStore';
import { CATEGORIES } from '../../../store/setting';
import { runSettings } from '../settings';

beforeEach(() => {
    localStorage.clear();
    useSettingsPanel.getState().close();
});

describe('the settings', () => {
    it('are each said whole: a name of its own, where it belongs and what it does', () => {
        const all = allSettings();
        expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
        for (const { id, title, category, about } of all) {
            expect(CATEGORIES.map((one) => one.id), id).toContain(category);
            expect(title && about.endsWith('.'), id).toBe(true);
        }
    });

    it('are all in what the command line lists', async () => {
        const listed = `${(await runSettings({})).summary}\n${(await runSettings({ name: 'keys' })).summary}`;
        for (const { id } of allSettings()) expect(listed, id).toMatch(new RegExp(`^${id.replace('.', '\\.')}[: ]`, 'm'));
    });

    it('are changed by their name, each in its own way', async () => {
        expect(await runSettings({ name: 'velocity', to: '40%' })).toMatchObject({ ok: true });
        expect(useAudioStore.getState().defaultVelocity).toBe(0.4);
        await runSettings({ name: 'Snap to the beat', to: 'on' });
        expect(useInTime.getState().on).toBe(true);
        const { id } = allSettings().find(({ category }) => category === 'keys')!;
        await runSettings({ name: id, to: 'Ctrl+Shift+Alt+J' });
        expect(useKeybindingsStore.getState().getBinding(id.slice('keys.'.length))).toEqual({ key: 'j', ctrl: true, shift: true, alt: true });
    });

    it('say what is wrong with what they are put to', async () => {
        expect((await runSettings({ name: 'velocity', to: '7' })).summary).toContain('0.05 to 1');
        expect((await runSettings({ name: 'in-time', to: 'maybe' })).summary).toContain('on or off');
        expect((await runSettings({ name: 'theme', to: 'purple' })).summary).toContain('It can be: ');
        expect((await runSettings({ name: 'nothing', to: '1' })).ok).toBe(false);
    });

    it('leave to the person what is theirs, and open it for them', async () => {
        const said = await runSettings({ name: 'channel', to: 'canary' });
        expect(said).toMatchObject({ ok: false, summary: expect.stringContaining('theirs to decide') });
        expect(useSettingsPanel.getState().open).toBe(true);
        // Every one that decides how far an assistant reaches is among them.
        for (const { id, category, yours } of allSettings()) if (category === 'assistant' && id !== 'reasoning') expect(yours, id).toBeDefined();
    });
});
