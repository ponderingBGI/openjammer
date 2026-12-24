import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/** What the hand shows by itself, and how long somebody new has to do nothing for it. */
const shows = (page: Page) => page.locator('.oj-shown__play').getAttribute('data-shown', { timeout: 9_000 });

test('somebody new who does nothing is shown the next thing by itself, once each', async ({ page }) => {
    test.setTimeout(90_000);
    await page.addInitScript(() => localStorage.removeItem('openjammer:shown-once'));
    await page.goto('/?core=web');
    // The keys are switched on by their number.
    expect(await shows(page)).toBe('shownSwitch');
    await page.keyboard.press('2');
    await expect(page.locator('.oj-shown')).toHaveCount(0);
    await expect(page.locator('[data-core-keys-on][aria-pressed="true"]')).toHaveText('2');
    // Once something was heard, a card can be gone into, by the key that does it now.
    for (const key of ['z', 'c', 'b']) await page.keyboard.press(key, { delay: 80 });
    expect(await shows(page)).toBe('shownInside');
    const key = await page.locator('.oj-shown__key').textContent();
    await page.locator('[data-canvas-node-root="synth"] .oj-node__header').hover();
    await page.keyboard.press(key!);
    await expect(page.locator('.oj-shown')).toHaveCount(0);
    await page.keyboard.press('Shift+Q');
    // More things come from the empty canvas. Shown to its end, it does not come again.
    expect(await shows(page)).toBe('shownAdd');
    await expect(page.locator('.oj-shown')).toHaveCount(0, { timeout: 9_000 });
    expect(await page.evaluate(() => localStorage.getItem('openjammer:shown-once'))).toBe('play inside add');
});
