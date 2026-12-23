import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, needsPageCore } from './journeys/coreSupport';

/** What a hand does to the song all the time, done by its name in the field (`src/components/Ask/songCommands.ts`). */

needsPageCore();

const pill = (page: Page, name: string | RegExp) => page.getByRole('group', { name: 'Transport' }).getByRole('button', { name });

async function byName(page: Page, words: string, title = words): Promise<void> {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await expect(page.getByRole('option').first()).toContainText(title, { ignoreCase: true });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option')).toHaveCount(0);
}

test('the first tempo of a project stays, and the song plays, stops, clicks and is taken back by name', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await byName(page, '90 bpm', 'Tempo 90');
    await expect(pill(page, 'Tempo 90 BPM')).toBeVisible();
    // The clock the song brings with it, made at the same time, keeps it.
    type Core = { __ojCore: { session: { patch: { nodes: Map<string, { kind: string; sets: Map<string, string> }> } } } };
    await expect.poll(() => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes.values()].find(({ kind }) => kind === 'ctl.transport')?.sets.get('bpm'))).toBe('90');
    await expect(pill(page, 'Tempo 90 BPM')).toBeVisible();

    await byName(page, 'tempo');
    await page.getByRole('spinbutton', { name: 'Tempo in BPM' }).fill('75');
    await page.keyboard.press('Enter');
    await expect(pill(page, 'Tempo 75 BPM')).toBeVisible();
    await byName(page, 'undo');
    await expect(pill(page, 'Tempo 90 BPM')).toBeVisible();

    await byName(page, 'metronome');
    await expect(pill(page, 'Metronome')).toHaveAttribute('aria-pressed', 'true');
    await byName(page, 'play');
    await expect(pill(page, 'Stop')).toBeVisible();
    await byName(page, 'stop');
    await expect(pill(page, 'Play')).toBeVisible();
});

test('a MIDI file opened by name goes into the song, its part with an instrument', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const long = (value: number) => [value >>> 24, (value >> 16) & 255, (value >> 8) & 255, value & 255];
    const events = [0, 0xc0, 33, 0, 0x90, 40, 110, 96, 0x80, 40, 0, 0, 0xff, 0x2f, 0];
    const buffer = Buffer.from([0x4d, 0x54, 0x68, 0x64, ...long(6), 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, ...long(events.length), ...events]);
    const chosen = page.waitForEvent('filechooser');
    await byName(page, 'import', 'Open file');
    await (await chosen).setFiles({ name: 'Walk.mid', mimeType: 'audio/midi', buffer });
    await expect(page.locator('.arrangement-lane').filter({ hasText: 'Walk' }).locator('.arrangement-clip')).toHaveCount(1);
    await expect(page.locator('[data-canvas-node-root]').filter({ hasText: 'Walk' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.arrangement-lane').filter({ hasText: 'Walk' })).toHaveCount(0);
});
