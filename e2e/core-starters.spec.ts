import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { newFromExample } from './helpers/newFromExample';
import { loudness } from './journeys/coreSupport';

/** The starter sets (`core/examples`), each opened from the File menu: tidy, all in sight, and music once Play is pressed. */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const cards = (page: Page) => page.locator('[data-canvas-node-root] > *:first-child').evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).filter((box) => box.width > 0).map(({ left, top, right, bottom }) => ({ left, top, right, bottom })));

for (const [name, node, count] of [['Beat', 'arp', 10], ['Loop station', 'loop', 7], ['Lofi', 'breath', 9]] as const) {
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
        if (name === 'Lofi') await expect(page.getByRole('button', { name: /^loop/i, pressed: true })).toBeVisible();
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
        await keyboardOn(page);
        await page.keyboard.down('e');
        await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
        await page.keyboard.up('e');
    });
}
