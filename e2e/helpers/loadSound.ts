import type { Page } from '@playwright/test';

/** Give an empty card its sound as a person does: its plus opens the library, and a file added there goes into the card. */
export async function loadSound(page: Page, card: string, file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
    await page.locator(`[data-canvas-node-root="${card}"]`).getByRole('button', { name: 'Choose a sound for this pad' }).click();
    await page.locator('[data-core-library-files]').setInputFiles(file);
}
