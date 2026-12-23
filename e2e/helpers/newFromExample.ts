import type { Page } from '@playwright/test';

/** Open File ▸ New from Example ▸ `label`, in a straight line as a hand goes: over the corner of the row below. */
export async function newFromExample(page: Page, label: string): Promise<void> {
    await page.locator('.oj-topbar').getByText('File', { exact: true }).click();
    await page.getByText('New from Example').hover();
    const set = page.getByRole('menuitem', { name: label });
    const box = await set.boundingBox();
    if (!box) throw new Error(`the submenu shows no ${label}`);
    await page.mouse.move(box.x + 30, box.y + box.height / 2, { steps: 12 });
    await page.mouse.down();
    await page.mouse.up();
}

/** Open a patch that is staged for the tests and offered to nobody, such as `wobble`. */
export async function openTestPatch(page: Page, name: string): Promise<void> {
    await page.evaluate((name) => { void (window as unknown as { __ojWebCore: { from(name: string): Promise<void> } }).__ojWebCore.from(name); }, name);
}
