import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/** Where the name's letters are, in whole pixels. */
const nameAt = (page: Page, selector: string) =>
    page.locator(selector).evaluate((el) => {
        const letters = document.createRange();
        letters.selectNodeContents(el);
        const { x, width, top, bottom } = letters.getBoundingClientRect();
        return [x, width, (top + bottom) / 2].map(Math.round);
    });

for (const colorScheme of ['light', 'dark'] as const) {
    test(`the start screen is the empty canvas in ${colorScheme}: nothing jumps when the app comes`, async ({ browser }) => {
        const context = await browser.newContext({ colorScheme, serviceWorkers: 'block' });
        const page = await context.newPage();
        const paper = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        await page.route('**/assets/*.js', (route) => route.abort());
        await page.goto('/?core=web');
        await page.evaluate(() => document.fonts.ready);
        const [name, ground] = [await nameAt(page, '.oj-boot-name'), await paper()];
        await expect(page.locator('.oj-boot-late')).toBeHidden();
        await page.unroute('**/assets/*.js');
        await page.goto('/?core=web');
        await expect(page.locator('.oj-topbar__brand')).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        expect(await nameAt(page, '.oj-topbar__brand')).toEqual(name);
        expect(await paper()).toBe(ground);
        await context.close();
    });
}
