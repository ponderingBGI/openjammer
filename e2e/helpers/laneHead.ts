import { expect, type Locator, type Page } from '@playwright/test';

/** The head of a lane: of the first one, or of the one with this name. */
export const laneHead = (page: Page, name?: string): Locator =>
    (name ? page.getByRole('listitem', { name, exact: true }) : page.locator('.arrangement-track')).first().locator('.arrangement-track__header');

/** How loud its track is, in dB. */
export const levelOf = async (head: Locator): Promise<number> => Number(await head.getByRole('slider', { name: / level$/ }).inputValue());

/** Take a tool from the ring that the right button brings on the head of a lane. */
export async function laneTool(page: Page, head: Locator, tool: string): Promise<void> {
    await head.click({ button: 'right', position: { x: 100, y: 50 } });
    const ring = page.getByRole('menu');
    await expect(ring).toBeVisible();
    await ring.getByRole('menuitem', { name: tool }).click();
    await expect(ring).toHaveCount(0);
}

/** Pull the head of a lane sideways, by px: its level. */
export async function pullLevel(page: Page, head: Locator, by: number): Promise<void> {
    const box = (await head.boundingBox())!;
    const [x, y] = [box.x + 100, box.y + box.height * 0.7];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by, y + 2, { steps: 8 });
    await page.mouse.up();
}
