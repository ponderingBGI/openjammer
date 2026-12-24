import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/** A song of any size is seen whole, however the canvas is zoomed: 150 cards, as somebody's live set has. */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');
test.use({ viewport: { width: 1512, height: 912 } });

const [ACROSS, DOWN] = [6020, 11620];
type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean; reasons?: string[] }> } } };
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const zoom = (page: Page) => page.locator('.node-canvas-content').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);

async function largeSong(page: Page): Promise<void> {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const said = await page.evaluate(async ([across, down]) => {
        const { session } = (window as unknown as Core).__ojCore;
        const all = Array.from({ length: 150 }, (_, i) => i);
        const made = await session.edit(all.map((i) => `node n${i} ${i % 3 ? 'audio.reverb' : 'instrument.synth'}`));
        const placed = await session.edit(all.map((i) => `layout node n${i} place x=${Math.round(((i % 10) * (across! - 300)) / 9)} y=${Math.round((Math.floor(i / 10) * (down! - 260)) / 14)}`));
        return [made.ok, placed.ok];
    }, [ACROSS, DOWN]);
    expect(said).toEqual([true, true]);
    await expect(page.locator('[data-canvas-node-root^="n"]')).toHaveCount(150);
}

/** Both far corners between the bar at the top and what lies at the bottom. */
async function seenWhole(page: Page): Promise<boolean> {
    const [first, last] = [(await card(page, 'n0').boundingBox())!, (await card(page, 'n149').boundingBox())!];
    const foot = (await page.locator('.arrangement-surface').boundingBox())?.y ?? 912;
    return first.x >= 0 && first.y >= 40 && last.x + last.width <= 1512 && last.y + last.height <= foot;
}

test('Alt+0, the keys and a pinch all go out until the whole of a large song is seen, over the timeline', async ({ page }) => {
    await largeSong(page);
    await expect(page.locator('.arrangement-surface')).toBeVisible();
    await page.mouse.move(760, 300);

    await page.keyboard.press('Alt+0');
    await expect.poll(() => seenWhole(page)).toBe(true);
    const whole = await zoom(page);
    expect(whole).toBeLessThan(0.1);

    // In again, and out by the keys, further than that, also while the timeline has them.
    await page.locator('.arrangement-surface').click({ position: { x: 700, y: 300 } });
    await page.keyboard.press('Alt+=');
    await expect.poll(() => zoom(page)).toBeGreaterThan(whole);
    for (let turn = 0; turn < 5; turn++) await page.keyboard.press('Alt+-');
    await expect.poll(() => zoom(page)).toBeLessThan(whole * 0.8);

    // And by a pinch, from near by: past what was the end of it, and not yet at the songs.
    await page.keyboard.press('Alt+0');
    await expect.poll(() => zoom(page)).toBeCloseTo(whole, 3);
    await page.mouse.move(760, 300);
    await page.keyboard.down('Control');
    for (let turn = 0; turn < 10; turn++) await page.mouse.wheel(0, -60);
    await expect.poll(() => zoom(page)).toBeGreaterThan(whole * 2);
    for (let turn = 0; turn < 40 && (await zoom(page)) > whole; turn++) await page.mouse.wheel(0, 60);
    await page.keyboard.up('Control');
    expect(await zoom(page)).toBeLessThanOrEqual(whole);
    await expect(page.locator('.songs')).toHaveCount(0);
});
