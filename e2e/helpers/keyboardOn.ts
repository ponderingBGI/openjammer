import { expect, type Page } from '@playwright/test';

/**
 * Switch a keyboard on by its number, as a person does before the keys of the
 * computer are notes; on already, it stays on.
 */
export async function keyboardOn(page: Page, number = 2): Promise<void> {
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press(`Shift+Digit${number}`);
    await expect(page.locator('[data-core-keys-on][aria-pressed="true"]')).toHaveText(String(number));
}
