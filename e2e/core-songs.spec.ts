import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { newFromExample } from './helpers/newFromExample';

/** All the songs, one step back from the open one (docs/shell.md, "The songs"). */

const cards = (page: Page) => page.locator('[data-canvas-node-root]');
const sheets = (page: Page) => page.locator('.songs__all .song-sheet');
const songs = (page: Page) => page.getByRole('region', { name: 'Songs' });
const opened = async (page: Page, count = 3) => { await expect(cards(page)).toHaveCount(count, { timeout: 30_000 }); };
/** How wide the open song is seen, of the window. */
const seen = (page: Page) => page.locator('.stage').evaluate((stage) => stage.getBoundingClientRect().width / window.innerWidth);
/** One step back, and at rest there: the sheets are as large as they are. */
const still = (page: Page) => expect.poll(() => sheets(page).first().evaluate((sheet) => Math.abs(sheet.getBoundingClientRect().width - (sheet as HTMLElement).offsetWidth) < 0.01)).toBe(true);
/** Something of one's own in it, else it is gone once it is left. A song that has just come is not in reach until it has faded in. */
const touch = async (page: Page, id = 'synth') => {
    const card = page.locator(`[data-canvas-node-root="${id}"]`);
    const x = async () => Math.round((await card.boundingBox())!.x);
    const from = await x();
    await expect(async () => {
        const at = (await card.locator('.oj-node__header').boundingBox())!;
        await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
        await page.mouse.down();
        await page.mouse.move(at.x + at.width / 2 + 40, at.y + at.height / 2 + 30, { steps: 4 });
        await page.mouse.up();
        expect(await x()).not.toBe(from);
    }).toPass();
};
const position = (page: Page) => page.locator('.oj-transport__position').textContent();

test('Q steps back until the song is a sheet, which plays on, and Escape goes back into it', async ({ page }) => {
    await page.goto('/');
    await opened(page);
    await page.locator('.node-canvas').click({ position: { x: 640, y: 80 } });
    await page.keyboard.press('q');
    await expect(songs(page)).toBeVisible();
    await still(page);
    const [sheet, stage] = await Promise.all([sheets(page).first().boundingBox(), page.locator('.stage').boundingBox()]);
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(sheet![side] - stage![side])).toBeLessThan(2);
    expect(stage!.width).toBeLessThan(600);

    await page.keyboard.press('Space');
    const from = await position(page);
    await expect.poll(() => position(page)).not.toBe(from);
    await expect(songs(page)).toBeVisible();
    await page.keyboard.press('Space');

    await page.keyboard.press('Escape');
    await expect(page.locator('.songs')).toHaveCount(0);
    expect(await page.locator('.stage').evaluate((stage) => (stage as HTMLElement).style.transform)).toBe('');
    await expect(page.locator('[data-surface-root="canvas"]')).toBeFocused();
    // The canvas answers as before.
    await page.locator('[data-canvas-node-root="synth"] .oj-node__header').click();
    await expect(page.locator('[data-canvas-node-root="synth"] .oj-node')).toHaveClass(/is-open/);
});

test('what is typed as the song still flies back goes into the field, and a press of its key gives it the keys again', async ({ page }) => {
    await page.goto('/');
    await opened(page);
    await page.locator('.node-canvas').click({ position: { x: 640, y: 80 } });
    await page.keyboard.press('q');
    await still(page);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    const field = page.getByRole('combobox', { name: 'Say what you want' });
    await expect(field).toBeFocused();
    await expect(page.locator('.songs')).toHaveCount(0);
    await page.keyboard.type('drums');
    await expect(field).toHaveValue('drums');

    await field.evaluate((element) => element.blur());
    await page.keyboard.press('Control+k');
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(field).toHaveCount(0);
});

test('a press on a sheet flies into that song, and the one left lies there with what is in it', async ({ page }) => {
    await page.goto('/');
    await opened(page);
    await touch(page);
    await newFromExample(page, 'Lofi');
    await opened(page, 9);
    await touch(page, 'keys');
    await page.getByRole('button', { name: 'OpenJammer', exact: true }).click();
    await still(page);
    await expect(sheets(page)).toHaveCount(2);
    await expect(sheets(page).first()).toHaveAccessibleName('Lofi');
    const other = sheets(page).nth(1);
    await expect(other.locator('.song-picture__card')).toHaveText(['Keys', 'Synth', 'Speaker']);
    await other.click();
    await opened(page, 3);
    await expect(page.locator('.songs')).toHaveCount(0);

    await page.keyboard.press('q');
    await expect(sheets(page).nth(1)).toHaveAccessibleName('Lofi');
    // Its cards and the clips of its three tracks.
    await expect(sheets(page).nth(1).locator('.song-picture__card')).toHaveCount(9);
    await expect(sheets(page).nth(1).locator('.song-picture__track')).toHaveCount(3);
});

test('a pinch out of the whole canvas goes to the songs, and one into a sheet goes in', async ({ page }) => {
    await page.goto('/');
    await opened(page);
    const pinch = async (step: number, until: () => Promise<boolean>) => {
        await page.keyboard.down('Control');
        for (let turns = 0; turns < 60 && !await until(); turns++) await page.mouse.wheel(0, step);
        await page.keyboard.up('Control');
    };
    await page.mouse.move(640, 250);
    await pinch(60, () => songs(page).isVisible());
    await still(page);
    const at = (await sheets(page).first().boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await pinch(-60, async () => await seen(page) > 0.9);
    await expect(page.locator('.songs')).toHaveCount(0);
});

test('the open song gets another name where it lies', async ({ page }) => {
    await page.goto('/');
    await opened(page);
    await page.locator('.node-canvas').click({ position: { x: 640, y: 80 } });
    await page.keyboard.press('q');
    await still(page);
    await page.locator('.songs__row').getByRole('button', { name: 'Untitled' }).click();
    await page.keyboard.type('Night drive');
    await page.keyboard.press('Enter');
    await expect(sheets(page).first()).toHaveAccessibleName('Night drive');
    await page.keyboard.press('Escape');
    await expect(page.locator('.songs')).toHaveCount(0);
    await expect(page.getByTestId('web-project-name')).toHaveText('Night drive');
});

test('a sheet is thrown off the table and its place brings it back; a new song only looked at is gone by itself', async ({ page }) => {
    await page.goto('/');
    await opened(page);
    await touch(page);
    await newFromExample(page, 'Beat');
    await opened(page, 10);
    // Nothing was done in this one.
    await newFromExample(page, 'Lofi');
    await opened(page, 9);
    await page.locator('.node-canvas').click({ position: { x: 640, y: 80 } });
    await page.keyboard.press('q');
    await still(page);
    await expect(sheets(page)).toHaveCount(2);
    const other = sheets(page).nth(1);
    const name = (await other.getAttribute('aria-label'))!;
    const place = songs(page).getByRole('button', { name: `Bring back ${name}` });
    const at = (await other.boundingBox())!;
    const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];

    // Pulled and let go with a still hand it lies back, and is not opened.
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 50, { steps: 4 });
    await page.waitForTimeout(250);
    await page.mouse.up();
    await expect(other).not.toHaveAttribute('popover');
    // The hand on it lifts it a little.
    expect(await other.boundingBox()).toMatchObject({ x: at.x, width: at.width });
    await expect(songs(page)).toBeVisible();

    // Over the edge of the window it is gone, however slow the hand.
    await page.mouse.down();
    await page.mouse.move(x, y + 100, { steps: 4 });
    await page.mouse.move(x, -20, { steps: 4 });
    await page.mouse.up();
    await expect(place).toBeVisible();
    await expect(sheets(page)).toHaveCount(1);
    await place.click();
    await expect(sheets(page)).toHaveCount(2);

    // By key, and it stays gone when the page comes back; the words know it still.
    await other.focus();
    await page.keyboard.press('Delete');
    await expect(place).toBeFocused();
    await page.reload();
    await opened(page, 9);
    await page.locator('.node-canvas').click({ position: { x: 640, y: 80 } });
    await page.keyboard.press('q');
    await still(page);
    await expect(sheets(page)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.songs')).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await page.keyboard.type(`bring back ${name}`);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await page.locator('.node-canvas').click({ position: { x: 640, y: 80 } });
    await page.keyboard.press('q');
    await expect(sheets(page)).toHaveCount(2);
});
