import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, needsPageCore } from './journeys/coreSupport';

/** A card is renamed where its name stands (`src/components/Nodes/CardTitle.tsx`), and the track it plays with it (`src/core/names.ts`). */

needsPageCore();

const title = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"] .oj-node__title`);
const field = (page: Page) => page.getByRole('textbox', { name: 'Name' });
const lane = (page: Page) => page.locator('.arrangement-track__name').first();

test('a double click renames a card in its place, as one step, and nothing gives its own name back', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const before = (await title(page, 'out').boundingBox())!;
    await title(page, 'out').getByText('Speaker').dblclick();
    await expect(field(page)).toBeFocused();
    // The words do not move when they come into the hand.
    const held = (await field(page).boundingBox())!;
    expect(Math.abs(held.x - before.x)).toBeLessThan(1);
    expect(Math.abs(held.y - before.y)).toBeLessThan(1.5);
    // Letters are the name's, not notes or tools.
    await page.keyboard.type('Left wall');
    await page.keyboard.press('Enter');
    await expect(title(page, 'out')).toHaveText('Left wall');
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(3);

    await page.keyboard.press('ControlOrMeta+z');
    await expect(title(page, 'out')).toHaveText('Speaker');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(title(page, 'out')).toHaveText('Left wall');

    // The key for the chosen card, and Escape.
    await page.keyboard.press('F2');
    await page.keyboard.type('No');
    await page.keyboard.press('Escape');
    await expect(title(page, 'out')).toHaveText('Left wall');
    await page.keyboard.press('F2');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await expect(title(page, 'out')).toHaveText('Speaker');
});

test('an instrument and its lane keep one name', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    // The song begins with the first press of Play.
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await expect(lane(page)).toHaveText('Synth');
    await expect(page.locator('.arrangement-track__header.is-blank')).toHaveCount(0);

    await title(page, 'synth').getByText('Synth').dblclick();
    await page.keyboard.type('Moonlight');
    await page.keyboard.press('Enter');
    await expect(lane(page)).toHaveText('Moonlight');
    await lane(page).dblclick();
    await page.keyboard.type('Sunrise');
    await page.keyboard.press('Enter');
    await expect(title(page, 'synth')).toHaveText('Sunrise');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(title(page, 'synth')).toHaveText('Moonlight');
    await expect(lane(page)).toHaveText('Moonlight');
});
