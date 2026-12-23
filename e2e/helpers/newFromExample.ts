import type { Page } from '@playwright/test';

/** Open File ▸ New from Example ▸ `label`. */
export async function newFromExample(page: Page, label: string): Promise<void> {
    await page.locator('.oj-topbar').getByText('File', { exact: true }).click();
    await page.getByText('New from Example').hover();
    await page.getByRole('menuitem', { name: label }).click();
}
