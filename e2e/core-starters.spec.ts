import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { newFromExample } from './helpers/newFromExample';
import { loudness } from './journeys/coreSupport';

/** The starter sets (`core/examples`), each opened from among the songs: tidy, all in sight, and music once Play is pressed. */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const cards = (page: Page) => page.locator('[data-canvas-node-root] > *:first-child').evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).filter((box) => box.width > 0).map(({ left, top, right, bottom }) => ({ left, top, right, bottom })));

for (const [name, node, count] of [['Beat', 'arp', 10], ['Loop station', 'loop', 7], ['Lofi', 'breath', 9], ['Night train', 'space', 29]] as const) {
    test(`${name} opens tidy, is silent until Play, and is played over by the keys`, async ({ page }) => {
        await page.goto('/');
        await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
        await newFromExample(page, name);
        await expect(page.locator(`[data-canvas-node-root="${node}"]`)).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('[data-canvas-node-root]')).toHaveCount(count);
        // Seen whole above the timeline, and none on another, once the view has settled.
        const lane = (await page.getByRole('button', { name: 'Play', exact: true }).boundingBox())!;
        await expect.poll(async () => {
            const all = await cards(page);
            const inSight = all.every((a) => a.left >= 0 && a.top >= 40 && a.right <= page.viewportSize()!.width && a.bottom <= lane.y);
            const apart = all.every((a, i) => all.every((b, j) => i >= j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
            return { count: all.length, inSight, apart };
        }).toEqual({ count, inSight: true, apart: true });
        // A song that goes round says so.
        if (name === 'Lofi' || name === 'Night train') await expect(page.getByRole('button', { name: /^loop/i, pressed: true })).toBeVisible();
        expect(await loudness(page)).toBeLessThan(0.001);
        await page.getByRole('button', { name: 'Play', exact: true }).click();
        await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
        // The timeline goes with it, so that what is played over it lands in time, and Stop goes back.
        const playhead = page.locator('.arrangement-playhead').first();
        const start = (await playhead.boundingBox())!.x;
        await expect.poll(async () => (await playhead.boundingBox())!.x).toBeGreaterThan(start + 5);
        await page.getByRole('button', { name: /^(Stop|Pause)$/ }).first().click();
        await expect(page.getByLabel('Playhead at 1.1')).toBeVisible();
        await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.001);
        // So many cards are seen from so far that the keys are not drawn on theirs: they play all the same.
        if (name === 'Night train') await page.keyboard.press('Shift+Digit2');
        else await keyboardOn(page);
        await page.keyboard.down('e');
        await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
        await page.keyboard.up('e');
    });
}

test('New Project is a page of its own, under a name of its own, with keys, a synth and a speaker', async ({ page }) => {
    await page.goto('/');
    const cards = page.locator('[data-canvas-node-root]');
    const name = page.getByTestId('web-project-name');
    await expect(cards).toHaveCount(3, { timeout: 30_000 });
    const first = await name.textContent();
    await newFromExample(page, 'Lofi');
    await expect(cards).toHaveCount(9, { timeout: 30_000 });
    const second = await name.textContent();
    await newFromExample(page, 'New');
    await expect(cards).toHaveCount(3, { timeout: 30_000 });
    expect(new Set([first, second, await name.textContent()]).size).toBe(3);
});

test('Lofi stays in place: Tab brings a card into sight as a pan, and a movement put in the song leaves the timeline at its beginning', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await newFromExample(page, 'Lofi');
    const room = page.locator('[data-canvas-node-root="room"]');
    await expect(room).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await cards(page)).length).toBe(9);
    const dial = room.locator('.sound-picture__bead').last();
    const left = async () => Math.round((await dial.boundingBox())!.x);
    /** How far the browser has scrolled `selector` by itself. */
    const scrolled = (selector: string) => page.locator(selector).first().evaluate((box) => [box.scrollLeft, box.scrollTop]);
    // At rest once two looks agree.
    let home = NaN;
    await expect.poll(async () => { const before = home; home = await left(); return home === before; }, { intervals: [300] }).toBe(true);

    const { width } = page.viewportSize()!;
    await page.mouse.move(width / 2, 60);
    for (let i = 0; i < 10; i++) await page.mouse.wheel(-100, 0);
    await expect.poll(left).toBeGreaterThan(width);
    await page.keyboard.press('Shift+Tab');
    await expect.poll(async () => {
        await page.keyboard.press('Tab');
        return left();
    }, { intervals: [50], timeout: 15_000 }).toBeLessThan(width);
    await expect.poll(() => scrolled('.node-canvas')).toEqual([0, 0]);
    // And back to a card on the other side: the browser alone goes one way only.
    const keys = page.locator('[data-canvas-node-root="keys"] .oj-node');
    await page.mouse.move(width / 2, 60);
    for (let i = 0; i < 20; i++) await page.mouse.wheel(100, 0);
    await expect.poll(async () => (await keys.boundingBox())!.x).toBeLessThan(-100);
    await expect.poll(async () => {
        await page.keyboard.press('Shift+Tab');
        return (await keys.boundingBox())!.x;
    }, { intervals: [50], timeout: 15_000 }).toBeGreaterThan(0);
    await expect.poll(() => scrolled('.node-canvas')).toEqual([0, 0]);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Alt+0');
    await expect.poll(left).toBe(home);

    await page.getByRole('button', { name: 'Play', exact: true }).click();
    const { x, y, width: size } = (await dial.boundingBox())!;
    await page.mouse.move(x + size / 2, y + size / 2);
    await page.mouse.down();
    for (let i = 1; i <= 15; i++) {
        await page.mouse.move(x + size / 2 - 3 * i, y + size / 2);
        await page.waitForTimeout(40);
    }
    await page.mouse.up();
    await page.getByRole('button', { name: 'Put this movement in the song' }).click();
    await expect(page.locator('.arrangement-automation__field')).toBeVisible();
    // Past the frame in which the line is brought into sight.
    await page.waitForTimeout(300);
    expect((await scrolled('.arrangement-scroll'))[0]).toBe(0);
});
