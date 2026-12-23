import { expect, test } from '@playwright/test';
import { activateCore, needsPageCore } from './journeys/coreSupport';

/**
 * `plugins.spec.ts` on the new core, in a page. A page runs no plugin of the
 * computer (CLAP, VST3, AU need the desktop app: docs/browser-core.md), so
 * the Browser lists the kinds the page itself runs, and offers no scan, no
 * Re-scan and no Installed tab, which could do nothing there. Hosted plugins in the list and the
 * card for one that stopped are the desktop app's: both are `test.fixme`.
 */
needsPageCore();

/** Open the Browser in insert context, asking until its listener is there (as plugins.spec.ts). */
async function openBrowser(page: import('@playwright/test').Page) {
    const browser = page.getByRole('dialog', { name: 'Browser' });
    await expect(async () => {
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('openjammer:open-browser', { detail: { context: 'insert' } })));
        await expect(browser).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 15_000 });
    return browser;
}

test('the Browser in a page lists the kinds it runs, to insert, and offers nothing a page cannot do', async ({ page }) => {
    await activateCore(page);
    const browser = await openBrowser(page);
    // Effects are an add-on that is out at first: search finds what it brings, and only search does.
    const delay = browser.getByRole('option', { name: 'Delay, OpenJammer', exact: true });
    await expect(browser.getByText(/\d+ kinds\. Drag one onto the canvas/)).toBeVisible();
    await expect(delay).toHaveCount(0);
    await browser.getByRole('searchbox').fill('delay');
    await expect(delay).toBeVisible();
    await expect(delay).toContainText('Space');
    await expect(delay.getByRole('button', { name: 'Insert', exact: true })).toBeVisible();
    // No plugin of the computer runs in a page: no scan, so no failed scan, no Re-scan and no Installed.
    await expect(browser.getByText('Scan failed')).toHaveCount(0);
    await expect(browser.getByRole('note')).toHaveCount(0);
    await expect(browser.getByRole('button', { name: 'Re-scan' })).toHaveCount(0);
    await expect(browser.getByRole('tab', { name: 'Installed' })).toHaveCount(0);
    await expect(browser.getByText(/\d+ kinds\. Drag one onto the canvas/)).toBeVisible();
    await expect(browser.getByText('Spinner', { exact: true })).toHaveCount(0);
});

test('the Browser interleaves built-ins and hosted plugins in insert context', async ({ page }) => {
    test.fixme(true, 'Product gap, by design: no plugin of the computer (CLAP, VST3, AU) runs in a page; the desktop app hosts them');
    await activateCore(page);
    const browser = await openBrowser(page);
    await expect(browser.getByRole('tab', { name: 'Installed' })).toBeVisible();
    await expect(browser.getByRole('option').filter({ hasText: /CLAP|VST3|AU/ }).first()).toBeVisible();
});

test('a plugin that stops answering is said politely, with Details', async ({ page }) => {
    test.fixme(true, 'Product gap, by design: no plugin runs in a page, so none can stop there; the Bench card is the desktop app\'s');
    await activateCore(page);
    const report = page.getByRole('status').filter({ hasText: 'stopped answering.' });
    await expect(report).toBeVisible();
});
