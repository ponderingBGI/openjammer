import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, needsPageCore } from './journeys/coreSupport';

/** `audio.tuner` on the page's own engine: the string that is heard, and how far off it is. */

needsPageCore();

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }>; patch: { wires: Map<string, string> } } } };
const edit = (page: Page, ...lines: string[]) => page.evaluate((all) => (window as unknown as Core).__ojCore.session.edit(all).then(({ ok }) => ok), lines);

test('a tuner added by name listens to the microphone, and says the note and which way to turn', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('guitar tuner');
    await expect(page.getByRole('option').first()).toContainText('tuner', { ignoreCase: true });
    await page.keyboard.press('Enter');
    const card = page.locator('[data-canvas-node-root="tuner"]');
    await expect(card).toBeVisible();
    await expect(page.locator('[data-canvas-node-root="in"]')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as Core).__ojCore.session.patch.wires.get('tuner.audio'))).toBe('in.audio');

    // The low E of a guitar, 20 cents under; then in tune.
    const dial = card.getByRole('meter');
    await expect(dial).toHaveAttribute('aria-valuetext', 'nothing heard');
    expect(await edit(page, 'node string audio.saw freq=81.46', 'layout node string place x=40 y=420', 'unwire tuner.audio', 'wire string.audio -> tuner.audio')).toBe(true);
    await page.mouse.click(640, 340);
    await expect(dial).toHaveAttribute('aria-valuetext', 'E2, 20 cents flat');
    await page.waitForTimeout(300);
    await page.screenshot({ path: test.info().outputPath('flat.png') });
    expect(await edit(page, 'set string.freq 82.407')).toBe(true);
    await expect(dial).toHaveAttribute('aria-valuetext', 'E2, in tune');
    // To be read from afar.
    await card.click({ position: { x: 40, y: 12 } });
    await page.keyboard.press('e');
    await page.waitForTimeout(800);
    await page.screenshot({ path: test.info().outputPath('in-tune.png') });
});
