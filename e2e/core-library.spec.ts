import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { loadSound } from './helpers/loadSound';
import { heard, hearThePage, patch, row, tone } from './helpers/shelf';

/**
 * The library is a shelf of sounds that are picked by ear
 * (`src/components/Library/CoreLibraryPanel.tsx`): heard without touching the
 * patch, put to use by Enter or by hand, taken off and brought back. On the
 * page's own engine, with a real mouse.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const FILES = [['Bass.wav', 80, 3], ['Lead one.wav', 440, 3], ['Pluck.wav', 880, 0.4]] as const;

test.beforeEach(async ({ page }) => {
    await hearThePage(page);
    await page.goto('/');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
    await expect(page.getByRole('region', { name: 'Library' })).toContainText('Drop sounds');
    await page.locator('[data-core-library-files]').setInputFiles(FILES.map(([name, hz, seconds]) => ({ name, mimeType: 'audio/wav', buffer: tone(hz, seconds) })));
    await expect(page.locator('[data-sound]')).toHaveCount(3);
    await expect(row(page, 'Bass')).toBeFocused();
});

test('sounds are heard on the shelf, and nothing else changes', async ({ page }) => {
    const before = await patch(page);
    await row(page, 'Lead one').click();
    await expect.poll(() => heard(page)).toBeGreaterThan(0.2);
    await row(page, 'Lead one').click();
    await expect.poll(() => heard(page)).toBeLessThan(0.001);
    await page.keyboard.press('ArrowUp');
    await expect(row(page, 'Bass')).toBeFocused();
    await expect.poll(() => heard(page)).toBeGreaterThan(0.2);
    expect(await patch(page)).toEqual(before);
    await expect(page.getByRole('button', { name: /^Undo/ })).toBeDisabled();
    // Space stops what is heard, and the song stays where it is.
    await page.keyboard.press(' ');
    await expect.poll(() => heard(page)).toBeLessThan(0.001);
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    // The letters are notes all the while.
    await keyboardOn(page);
    await page.keyboard.down('z');
    await expect(page.locator('[data-core-key][aria-pressed="true"]')).toHaveCount(1);
    await page.keyboard.up('z');

    // One that nothing uses is heard after a reload too.
    await page.reload();
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
    await row(page, 'Lead one').click();
    await expect.poll(() => heard(page)).toBeGreaterThan(0.2);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: 'Library' })).toHaveCount(0);
    await expect.poll(() => heard(page)).toBeLessThan(0.001);
});

test('Enter and a drag put a sound to use, and one in use stays on the shelf', async ({ page }) => {
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await patch(page)).samples).toEqual(['sample Bass.wav']);
    await expect.poll(async () => (await patch(page)).wires).toContain('sample.audio');
    await page.keyboard.press('Delete');
    await expect(row(page, 'Bass')).toContainText('On Sample');

    await row(page, 'Pluck').dragTo(page.locator('[data-canvas-node-root="sample"] [data-sample-state]'));
    await expect.poll(async () => (await patch(page)).samples).toEqual(['sample Pluck.wav']);
    await row(page, 'Lead one').dragTo(page.locator('[data-surface-root="arrangement"]'), { targetPosition: { x: 500, y: 200 } });
    await expect(page.locator('.arrangement-clip')).toHaveCount(1);
});

test('a sampler opens the shelf, and the sound chosen there goes into it', async ({ page }) => {
    await page.keyboard.press('Escape');
    const library = page.getByRole('region', { name: 'Library' });
    await expect(library).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { __ojCore: { session: { edit: (lines: string[]) => Promise<unknown> } } }).__ojCore.session.edit(['node smp audio.sampler', 'layout node smp place x=700 y=40 text="Hits"']));
    const card = page.locator('[data-canvas-node-root="smp"]');
    // All of an empty one is the place for a sound: no dial, no list.
    await expect(card.getByRole('slider')).toHaveCount(0);
    await card.getByRole('button', { name: 'Choose a sound for this pad' }).click();
    await expect(library).toBeVisible();
    await expect(card.locator('[data-empty-pad]')).toHaveClass(/is-drop-target/);
    // A press hears it; the arrow on its row puts it where one waits.
    await row(page, 'Lead one').click();
    await row(page, 'Lead one').getByRole('button', { name: 'Into Hits' }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('smp')?.sets.get('zone1'))).toMatch(/:Lead-one\.wav$/);
    // It was opened for the card, and goes once the card has its sound.
    await expect(library).toHaveCount(0);
    await expect(card.locator('[data-pad]')).toHaveAttribute('aria-label', 'Lead-one');
    await expect(card.locator('[data-empty-pad]')).not.toHaveClass(/is-drop-target/);
});

test('a file added while a card waits for a sound goes into that card', async ({ page }) => {
    await page.keyboard.press('Escape');
    const edit = (lines: string[]) => page.evaluate((lines) => (window as unknown as { __ojCore: { session: { edit: (lines: string[]) => Promise<unknown> } } }).__ojCore.session.edit(lines), lines);
    await edit(['node one audio.sample', 'layout node one place x=700 y=40']);
    await loadSound(page, 'one', { name: 'Rain.wav', mimeType: 'audio/wav', buffer: tone(330, 0.5) });
    const card = page.locator('[data-canvas-node-root="one"]');
    await expect(card.locator('[data-sample-state="loaded"]')).toBeVisible();
    await expect(card.locator('[data-empty-pad]')).toHaveCount(0);
    // The library was opened for the card, and no card came for the file.
    await expect(page.getByRole('region', { name: 'Library' })).toHaveCount(0);
    await expect.poll(async () => (await patch(page)).samples).toEqual(['one Rain.wav']);
});

test('a name and its tags are typed in one field, and Delete is undone', async ({ page }) => {
    await page.keyboard.press('F2');
    await page.keyboard.type('Deep bass #low');
    await page.keyboard.press('Enter');
    await expect(row(page, 'Deep bass')).toBeFocused();
    await page.getByRole('button', { name: 'low', exact: true }).click();
    await expect(page.locator('[data-sound]')).toHaveCount(1);
    await row(page, 'Deep bass').click();
    await page.keyboard.press('Delete');
    await expect(row(page, 'Deep bass')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(row(page, 'Deep bass')).toHaveCount(1);
});

test('Escape on the canvas closes the shelf, then the help panel, one a press', async ({ page }) => {
    await page.mouse.click(400, 440);
    await page.keyboard.press('Shift+?');
    const help = page.getByRole('complementary', { name: 'Explain' });
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-core-library]')).toHaveCount(0);
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);
});
