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
/** Hold still: the way between them is a spring. */
const still = async (page: Page) => {
    let before = -1;
    await expect.poll(async () => { const now = await seen(page); const same = now === before; before = now; return same; }).toBe(true);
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

test('a press on a sheet flies into that song, and the one left lies there with what is in it', async ({ page }) => {
    await page.goto('/');
    await opened(page);
    await newFromExample(page, 'Lofi');
    await opened(page, 9);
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
