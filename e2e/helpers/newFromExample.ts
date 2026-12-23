import type { Page } from '@playwright/test';

/** Open File ▸ New from Example ▸ `label`. */
export async function newFromExample(page: Page, label: string): Promise<void> {
    await page.locator('.oj-topbar').getByText('File', { exact: true }).click();
    await page.getByText('New from Example').hover();
    await page.getByRole('menuitem', { name: label }).click();
}

/** Open a patch that is staged for the tests and offered to nobody, such as `wobble`. */
export async function openTestPatch(page: Page, name: string): Promise<void> {
    await page.evaluate((name) => { void (window as unknown as { __ojWebCore: { from(name: string): Promise<void> } }).__ojWebCore.from(name); }, name);
}
