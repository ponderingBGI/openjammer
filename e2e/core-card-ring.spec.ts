import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/**
 * What can be done to a card, without a menu: a flick of the right button on
 * it, the ring that stays when it is only pressed, and the field that opens
 * on the paper.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const cards = (page: Page) => page.locator('[data-canvas-node-root]');
const cables = (page: Page) => page.locator('.oj-cable__hit');
const ring = (page: Page) => page.getByRole('menu', { name: 'Synth' });

/** A place on the synth where nothing is but the card. */
async function onSynth(page: Page) {
    const box = (await page.locator('[data-canvas-node-root="synth"] .oj-node__title').boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Hold the right button on the synth, go this way, and let go. */
async function flick(page: Page, dx: number, dy: number) {
    const { x, y } = await onSynth(page);
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(x + dx, y + dy, { steps: 3 });
    await page.mouse.up({ button: 'right' });
}

test.beforeEach(async ({ page }) => {
    await page.goto('/?core=web');
    await expect(cards(page)).toHaveCount(3, { timeout: 30_000 });
});

test('a flick duplicates, unplugs and removes, and undo takes each back', async ({ page }) => {
    const wired = await cables(page).count();
    expect(wired).toBeGreaterThan(0);

    await flick(page, 60, 0);
    await expect(cards(page)).toHaveCount(4);
    await expect(ring(page)).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(cards(page)).toHaveCount(3);

    await flick(page, -60, 0);
    await expect(cables(page)).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(cables(page)).toHaveCount(wired);

    await flick(page, 0, 60);
    await expect(cards(page)).toHaveCount(2);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(cards(page)).toHaveCount(3);
});

test('a press leaves the ring there; up opens the field about the card, with nothing to add in it', async ({ page }) => {
    await flick(page, 0, 0);
    await expect(ring(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ring(page)).toHaveCount(0);

    await flick(page, 0, 0);
    await ring(page).getByRole('menuitem', { name: 'Ask about it' }).click();
    const field = page.getByRole('dialog', { name: 'Ask' });
    await expect(field.getByRole('combobox')).toBeFocused();
    await expect(field.getByRole('option')).toHaveCount(0);
    await page.keyboard.type('dupl');
    await expect(field.getByRole('option', { name: 'Duplicate' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(cards(page)).toHaveCount(4);
});

test('up and to the right goes inside', async ({ page }) => {
    const synth = page.locator('[data-canvas-node-root="synth"] .oj-node');
    const width = (await synth.boundingBox())!.width;
    await flick(page, 45, -45);
    await expect.poll(async () => (await synth.boundingBox())!.width).toBeGreaterThan(width * 1.7);
    await expect(cards(page)).toHaveCount(3);
});

test('on the paper the right button opens the field with what can be added, and it is added there', async ({ page }) => {
    const { x, y } = await onSynth(page);
    await page.mouse.click(x, y - 60, { button: 'right' });
    const field = page.getByRole('dialog', { name: 'Ask' });
    await expect(ring(page)).toHaveCount(0);
    await expect.poll(() => field.getByRole('option').count()).toBeGreaterThan(5);
    await field.getByRole('option', { name: 'Delay' }).click();
    await expect(cards(page)).toHaveCount(4);
});
