import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness } from './journeys/coreSupport';

/** An effect taken out of the sound and put back in, heard on the page's own engine. */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }> } };
const edit = (page: Page, lines: string[]) => page.evaluate((said) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: said }).then(({ ok }) => ok), lines.join('\n'));

test('a press on its button, or 0, takes the chosen effect out and puts it back, each one step of undo', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // A filter that lets next to nothing through: how loud it is says whether the sound goes past it.
    expect(await edit(page, ['node dark audio.filter cutoff=20', 'node tone audio.saw freq=880', 'wire tone.audio -> dark.audio', 'wire dark.audio -> out.audio'])).toBe(true);
    const card = page.locator('[data-canvas-node-root="dark"]');
    const button = card.getByRole('button', { name: 'Dark on' });
    const pressed = (on: boolean) => expect(button).toHaveAttribute('aria-pressed', String(on));
    await pressed(true);
    await page.waitForTimeout(500);
    const dark = await loudness(page);
    const isPast = () => expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(Math.max(0.02, dark * 5));
    const isThrough = () => expect.poll(() => loudness(page), { timeout: 5_000 }).toBeLessThan(Math.max(0.01, dark * 2));

    await card.hover();
    await button.click();
    await pressed(false);
    await isPast();
    await page.keyboard.press('ControlOrMeta+z');
    await pressed(true);
    await isThrough();

    await card.locator('.oj-node__title').click();
    await page.keyboard.press('0');
    await pressed(false);
    await isPast();
    await page.keyboard.press('0');
    await pressed(true);
    await isThrough();
});
