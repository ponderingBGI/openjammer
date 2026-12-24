import { expect, type Page } from '@playwright/test';

/** The button of a song, pulled along its wave until it says four bars. */
export async function bring(page: Page, id: string): Promise<void> {
    const node = page.locator(`[data-canvas-node-root="${id}"]`);
    // Waits until the card stands still.
    await node.locator('[data-player-press]').hover();
    await page.mouse.down();
    // The canvas may still move under the hand.
    await expect(async () => {
        const wave = (await node.locator('.song-deck__ahead').boundingBox())!;
        await page.mouse.move(wave.x + (4 / 36) * wave.width, wave.y + wave.height / 2, { steps: 6 });
        await expect(node.locator('.song-deck__bring .is-chosen')).toHaveText('4', { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await page.mouse.up();
}
