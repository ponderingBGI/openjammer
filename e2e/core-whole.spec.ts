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

test('from far away a card is a tile: it is carried by any part of it, pressed you fly to it, and Alt+0 twice comes back', async ({ page }) => {
    await largeSong(page);
    await page.mouse.move(760, 300);
    await page.keyboard.press('Alt+0');
    await expect.poll(() => seenWhole(page)).toBe(true);
    const whole = await zoom(page);
    const tiles = page.locator('.far-card');
    await expect(tiles).toHaveCount(await page.locator('[data-canvas-node-root]').count());
    // Names that can be read, none on another.
    const names = await page.locator('.far-card__name').evaluateAll((all) => all.map((one) => { const { left, right, top, bottom } = one.getBoundingClientRect(); return { left, right, top, bottom }; }));
    expect(names.length).toBeGreaterThan(20);
    for (const { top, bottom } of names) expect(bottom - top).toBeGreaterThan(10);
    expect(names.filter((a, i) => names.some((b, j) => j > i && a.left < b.right && b.left < a.right && a.top < b.bottom - 1 && b.top < a.bottom - 1))).toEqual([]);

    // Its lower edge, which is no handle near by.
    const box = () => card(page, 'n77').locator('.oj-node').boundingBox();
    const at = (await box())!;
    const [x, y] = [at.x + at.width / 2, at.y + at.height - 1];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 5 });
    await page.mouse.up();
    expect((await box())!.x - at.x).toBeCloseTo(60, 0);
    expect(await zoom(page)).toBeCloseTo(whole, 4);

    await page.mouse.click(x + 60, y);
    await expect.poll(() => zoom(page)).toBe(1);
    await expect(tiles).toHaveCount(0);
    await expect(card(page, 'n77').locator('.oj-node__header')).toBeInViewport({ ratio: 1 });

    const here = await page.locator('.node-canvas-content').evaluate((el) => getComputedStyle(el).transform);
    await page.keyboard.press('Alt+0');
    await expect.poll(() => zoom(page)).toBeLessThan(0.1);
    await expect.poll(() => seenWhole(page)).toBe(true);
    await page.waitForTimeout(400);
    await page.keyboard.press('Alt+0');
    await expect.poll(() => page.locator('.node-canvas-content').evaluate((el) => getComputedStyle(el).transform)).toBe(here);
});

test('tidied up, a large song fits the window and is seen several times larger, and one Ctrl+Z puts every card back', async ({ page }) => {
    await largeSong(page);
    const wired = await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit(
        Array.from({ length: 50 }, (_, i) => 3 * i).flatMap((i) => [`wire n${i}.audio -> n${i + 1}.audio`, `wire n${i + 1}.audio -> n${i + 2}.audio`]),
    ));
    expect(wired.ok).toBe(true);
    await page.mouse.move(760, 300);
    await page.keyboard.press('Alt+0');
    await expect.poll(() => seenWhole(page)).toBe(true);
    const whole = await zoom(page);
    const places = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-canvas-node-root]')].map((root) => [root.dataset.canvasNodeRoot!, root.getBoundingClientRect()] as const)
        .map(([id, { left, top, right, bottom }]) => [id, { left, top, right, bottom }])));
    /** How far each card of the song stands from its first one, on the canvas. The three that were there lie over others, and slide off them as it comes. */
    const apart = async () => {
        const [all, by] = [await places(), await zoom(page)];
        return Object.entries(all).filter(([id]) => /^n\d/.test(id)).map(([id, { left, top }]) => [id, (left - all.n0!.left) / by, (top - all.n0!.top) / by] as const);
    };
    const before = await apart();

    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: 'Say what you want' }).fill('tidy up');
    await expect(page.getByRole('option').first()).toHaveText('Tidy up');
    await page.keyboard.press('Enter');
    await expect.poll(() => zoom(page), { timeout: 15_000 }).toBeGreaterThan(whole * 2);
    // They have arrived, and their cables hang between them again.
    await expect(page.locator('.node-canvas-content[data-flock]')).toHaveCount(0);
    await expect(page.locator('.connections-layer')).toHaveCSS('opacity', '1');
    const foot = (await page.locator('.arrangement-surface').boundingBox())?.y ?? 912;
    const tidy = await places();
    for (const [id, { left, top, right, bottom }] of Object.entries(tidy)) expect([id, left >= 0, top >= 0, right <= 1512, bottom <= foot]).toEqual([id, true, true, true, true]);
    for (let i = 0; i < 150; i += 3) {
        expect(tidy[`n${i}`]!.right).toBeLessThan(tidy[`n${i + 1}`]!.left);
        expect(tidy[`n${i + 1}`]!.right).toBeLessThan(tidy[`n${i + 2}`]!.left);
    }

    await page.keyboard.press('Control+z');
    await expect.poll(async () => {
        const back = new Map((await apart()).map(([id, x, y]) => [id, [x, y] as const]));
        return before.filter(([id, x, y]) => Math.hypot(back.get(id)![0] - x, back.get(id)![1] - y) > 20).map(([id]) => id);
    }, { timeout: 15_000 }).toEqual([]);
    await expect.poll(() => seenWhole(page)).toBe(true);
});
