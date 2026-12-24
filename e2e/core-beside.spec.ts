import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { needsPageCore } from './journeys/coreSupport';

/** What unfolds where it is needed: the settings beside a live canvas, and a track under the last one. */
needsPageCore();

async function openCore(page: Page): Promise<void> {
    await page.goto('/?core=web');
    await expect(cards(page)).toHaveCount(3);
}
const lanes = (page: Page) => page.locator('.arrangement-track');
const cards = (page: Page) => page.locator('[data-canvas-node-root]');
/** What the keyboard plays now. */
const played = (page: Page) => page.evaluate(() => {
    const { wires } = (window as unknown as { __ojCore: { session: { patch: { wires: Map<string, string> } } } }).__ojCore.session.patch;
    const to = [...wires].find(([, from]) => from === 'keys.notes')?.[0].split('.')[0];
    return [...wires].find(([, from]) => from === `${to}.notes`)?.[0].split('.')[0] ?? to;
});

test('the settings stand beside the canvas, which stays live, and make room for the library', async ({ page }) => {
    await openCore(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('region', { name: 'Settings' });
    await expect(settings).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const [panel, dock] = [(await settings.boundingBox())!, (await page.locator('[data-surface-root="arrangement"]').boundingBox())!];
    expect(panel.x + panel.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(panel.y + panel.height).toBeLessThanOrEqual(dock.y);

    // Dark at once, with the canvas still in the hand.
    const ground = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-primary'));
    const light = await ground();
    await settings.getByRole('radio', { name: 'Dark' }).click();
    await expect.poll(ground).not.toBe(light);
    const card = cards(page).first().locator('.oj-node__header');
    const before = (await card.boundingBox())!;
    // The browser takes no press while the light spreads.
    await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x + 60, y + 12) !== document.documentElement, before)).toBe(true);
    await page.mouse.move(before.x + 60, before.y + 12);
    await page.mouse.down();
    await page.mouse.move(before.x + 90, before.y + 52, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await card.boundingBox())!.y - before.y)).toBeGreaterThan(20);

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('openjammer:ask', { detail: { words: 'library' } })));
    await expect(page.getByRole('option', { name: 'Library', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Library' })).toBeVisible();
    await expect(settings).toBeHidden();
});

test('a track is added in the place under the last one, with its card, and is one step of undo', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await openCore(page);
    await expect(lanes(page)).toHaveCount(1);
    const [before, first] = [await cards(page).count(), await played(page)];
    const plus = page.getByRole('button', { name: 'Add a track' });
    await plus.hover();
    await plus.click();
    const shelf = page.getByRole('listbox', { name: 'Commands' });
    // What only shapes a sound has no track.
    await expect(shelf.getByRole('option', { name: 'Piano' })).toBeVisible();
    await expect(shelf.getByRole('option', { name: 'Reverb' })).toHaveCount(0);
    await shelf.getByRole('option', { name: 'Piano' }).click();
    await expect(lanes(page)).toHaveCount(2);
    await expect(cards(page)).toHaveCount(before + 1);
    // It is chosen, so the keys play it.
    await expect.poll(() => played(page)).toBe('piano');

    const lane = (await lanes(page).last().boundingBox())!;
    await page.mouse.dblclick(lane.x + 600, lane.y + lane.height + 40);
    await shelf.getByRole('option', { name: 'Drums' }).click();
    await expect(lanes(page)).toHaveCount(3);
    await expect.poll(() => played(page)).toBe('drums');
    // Every card is in sight above the timeline, also those that came with their track.
    const edge = (await page.locator('.oj-dock-edge__grip').first().boundingBox())!;
    await expect.poll(async () => {
        const boxes = await Promise.all((await page.locator('.oj-node').all()).map((card) => card.boundingBox()));
        return boxes.length === before + 2 && boxes.every((box) => box && box.x >= 0 && box.x + box.width <= 1280 && box.y + box.height <= edge.y);
    }).toBe(true);

    await page.keyboard.press('Control+z');
    await expect(lanes(page)).toHaveCount(2);
    await expect(cards(page)).toHaveCount(before + 1);
    await page.keyboard.press('Control+z');
    await expect(lanes(page)).toHaveCount(1);
    await expect(cards(page)).toHaveCount(before);
    await expect.poll(() => played(page)).toBe(first);
});

test('a sampler comes before the Speaker, and stays in sight beside the library that is opened for it', async ({ page }) => {
    await openCore(page);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('sampler');
    await expect(page.getByRole('option', { name: /^Sampler/ }).first()).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(cards(page)).toHaveCount(4);
    const box = async (id: string) => (await page.locator(`[data-canvas-node-root="${id}"] .oj-node`).boundingBox())!;
    const ends = async (id: string) => { const { x, width } = await box(id); return x + width; };
    // Its sound goes on to the right, over nothing.
    await expect.poll(async () => await ends('sampler') < (await box('out')).x).toBe(true);
    expect((await box('sampler')).x).toBeGreaterThan(await ends('keys'));

    await page.locator('[data-canvas-node-root="sampler"] .oj-node__header').click({ position: { x: 50, y: 10 } });
    await page.locator('[data-canvas-node-root="sampler"]').getByRole('button', { name: 'Library…' }).click();
    const library = page.getByRole('region', { name: 'Library' });
    await expect(library).toBeVisible();
    await expect.poll(async () => await ends('sampler') < (await library.boundingBox())!.x).toBe(true);
});
