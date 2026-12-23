import { expect, type Page } from '@playwright/test';

/**
 * Click a card open, as a person does to reach what it folds away at rest:
 * the sockets with nothing in them, the rarely turned dials, the numbers.
 * One card is open at a time; a card that is open already stays so.
 */
export async function openCard(page: Page, id: string): Promise<void> {
    const card = page.locator(`[data-canvas-node-root="${id}"] .oj-node`).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    if (!(await card.getAttribute('class'))?.includes('is-open')) await card.locator('.oj-node__header').click();
    await expect(card).toHaveClass(/is-open/);
    // It has unfolded, and the canvas has slid along: nothing moves under the pointer.
    await expect
        .poll(async () => {
            const was = JSON.stringify(await card.boundingBox());
            await page.waitForTimeout(120);
            return JSON.stringify(await card.boundingBox()) === was;
        })
        .toBe(true);
}
