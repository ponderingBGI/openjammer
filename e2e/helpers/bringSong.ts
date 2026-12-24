import type { Page } from '@playwright/test';

/** The button of a song, pulled along its wave to a bar or so. */
export async function bring(page: Page, id: string): Promise<void> {
    const node = page.locator(`[data-canvas-node-root="${id}"]`);
    const press = (await node.locator('[data-player-press]').boundingBox())!;
    const wave = (await node.locator('.song-deck__ahead').boundingBox())!;
    await page.mouse.move(press.x + press.width / 2, press.y + press.height / 2);
    await page.mouse.down();
    await page.mouse.move(wave.x + (4 / 36) * wave.width, press.y + press.height / 2, { steps: 6 });
    await page.mouse.up();
}
