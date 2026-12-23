import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { goInsideClip, openCoreStarter, settleField } from './journeys/coreSupport';

/**
 * The right button on the timeline, with a real mouse: the ring of tools on a
 * clip and on a note, and the view in the hand on open ground.
 */

const clips = (page: Page) => page.locator('.arrangement-clip[data-clip-id]');
const notes = (page: Page) => page.locator('.piano-roll-note[data-note-id]');
const ring = (page: Page) => page.getByRole('menu');

/** Hold the right button in the middle of something, go this way, and let go. */
async function flick(page: Page, on: ReturnType<Page['locator']>, dx: number, dy: number) {
    const box = (await on.boundingBox())!;
    const right = Math.min(box.x + box.width, page.viewportSize()!.width);
    const [x, y] = [(box.x + right) / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'right' });
    await expect(ring(page)).toBeVisible();
    await page.mouse.move(x + dx, y + dy, { steps: 3 });
    await page.mouse.up({ button: 'right' });
}

test.beforeEach(async ({ page }) => {
    await openCoreStarter(page, 'Paper Sketch');
    await expect(clips(page)).toHaveCount(3);
});

test('a flick makes another clip, cuts one and removes one, and undo takes each back', async ({ page }) => {
    await page.keyboard.press('ControlOrMeta+0');
    await settleField(page);
    const first = clips(page).first();
    for (const [dx, dy, count] of [[60, 0, 4], [-44, -44, 4], [0, 60, 2]] as const) {
        await flick(page, first, dx, dy);
        await expect(clips(page)).toHaveCount(count);
        await expect(ring(page)).toHaveCount(0);
        await page.keyboard.press('ControlOrMeta+z');
        await expect(clips(page)).toHaveCount(3);
    }
});

test('inside a clip a flick removes a note, and the keys are the notes’ again', async ({ page }) => {
    await goInsideClip(page, clips(page).first());
    const all = await notes(page).count();
    await flick(page, notes(page).nth(5), 0, 60);
    await expect(notes(page)).toHaveCount(all - 1);
    await page.keyboard.press('ControlOrMeta+a');
    await expect(page.locator('.piano-roll-note.is-selected')).toHaveCount(all - 1);
});

test('up asks about the clip, ready to type, and leaves it in sight', async ({ page }) => {
    const asked = clips(page).first();
    await flick(page, asked, 0, -60);
    const field = page.getByRole('dialog', { name: 'Ask' });
    await expect(field.getByRole('combobox')).toBeFocused();
    const apart = async () => {
        const [over, clip] = [(await field.boundingBox())!, (await asked.boundingBox())!];
        return over.y + over.height <= clip.y || over.y >= clip.y + clip.height;
    };
    await expect.poll(apart).toBe(true);
    await expect(clips(page)).toHaveCount(3);
});

test('on open ground the view goes with the hand', async ({ page }) => {
    const view = page.locator('.arrangement-scroll');
    const box = (await view.boundingBox())!;
    const from = { x: box.x + box.width - 200, y: box.y + box.height - 20 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(from.x - 150, from.y, { steps: 4 });
    await page.mouse.up({ button: 'right' });
    await expect.poll(() => view.evaluate((element) => element.scrollLeft)).toBe(150);
    await expect(ring(page)).toHaveCount(0);
});
