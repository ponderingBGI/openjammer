import type { Page } from '@playwright/test';

/** Step back to all the songs by the name of the app, and press the sheet called `label` at the foot: an example, or `New`. */
export async function newFromExample(page: Page, label: string): Promise<void> {
    await page.getByRole('button', { name: 'OpenJammer', exact: true }).click();
    await page.getByRole('list', { name: 'Begin another' }).getByRole('button', { name: label, exact: true }).click();
}

/** Open a patch that is staged for the tests and offered to nobody, such as `wobble`. */
export async function openTestPatch(page: Page, name: string): Promise<void> {
    await page.evaluate((name) => { void (window as unknown as { __ojWebCore: { from(name: string): Promise<void> } }).__ojWebCore.from(name); }, name);
}
