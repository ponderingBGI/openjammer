import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { needsPageCore, openCoreStarter } from './journeys/coreSupport';

needsPageCore();

/** Where the name's letters are, in whole pixels, and their colour. */
const nameOn = (page: Page, selector: string) =>
    page.locator(selector).evaluate((el) => {
        const letters = document.createRange();
        letters.selectNodeContents(el);
        const { x, width, top, bottom } = letters.getBoundingClientRect();
        return { at: [x, width, (top + bottom) / 2].map(Math.round), colour: getComputedStyle(el).color };
    });

for (const colorScheme of ['light', 'dark'] as const) {
    test(`the start screen is the empty canvas in ${colorScheme}: nothing jumps when the app comes`, async ({ browser }) => {
        const context = await browser.newContext({ colorScheme, serviceWorkers: 'block' });
        const page = await context.newPage();
        const paper = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        await page.route('**/assets/*.js', (route) => route.abort());
        await page.goto('/?core=web');
        await page.evaluate(() => document.fonts.ready);
        const [name, ground] = [await nameOn(page, '.oj-boot-name'), await paper()];
        await expect(page.locator('.oj-boot-late')).toBeHidden();
        await page.unroute('**/assets/*.js');
        await page.goto('/?core=web');
        await expect(page.locator('.oj-topbar__brand')).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        expect(await nameOn(page, '.oj-topbar__brand')).toEqual(name);
        expect(await paper()).toBe(ground);
        await context.close();
    });
}

test('the first cards show where they stay', async ({ page }) => {
    await page.addInitScript(() => {
        const places = ((window as unknown as { places: string[] }).places = [] as string[]);
        const look = () => {
            const card = document.querySelector('[data-canvas-node-root]')?.firstElementChild?.getBoundingClientRect();
            const place = card && `${Math.round(card.x)},${Math.round(card.y)}`;
            if (place && place !== places.at(-1)) places.push(place);
            requestAnimationFrame(look);
        };
        look();
    });
    await openCoreStarter(page);
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => (window as unknown as { places: string[] }).places)).toHaveLength(1);
});
