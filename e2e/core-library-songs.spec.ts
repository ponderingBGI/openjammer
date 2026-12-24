import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { heard, hearThePage, mp3, patch, row } from './helpers/shelf';

/**
 * Songs that their artists give away (`src/songs/`), found by the library's
 * own field, heard from the web, and kept offline with their licence. The
 * archive on the web is played by this file: no test asks the real one.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const RELEASES = {
    open: { licenseurl: 'https://creativecommons.org/licenses/by/4.0/', files: [{ name: 'a.mp3', format: 'VBR MP3', title: 'Open Night', artist: 'Lea', length: '40', size: '160000' }] },
    closed: { licenseurl: 'http://creativecommons.org/licenses/by-nc-nd/3.0/', files: [{ name: 'b.mp3', format: 'VBR MP3', title: 'Closed Night', artist: 'Ben', length: '40', size: '160000' }] },
};
type Id = keyof typeof RELEASES;
const CORS = { 'access-control-allow-origin': '*' };

/** Be the archive, and count what is asked of it. */
async function beTheArchive(page: Page): Promise<string[]> {
    const asked: string[] = [];
    await page.route('https://archive.org/**', async (route) => {
        const url = new URL(route.request().url());
        asked.push(url.pathname);
        const [, kind, id] = url.pathname.split('/');
        if (kind === 'advancedsearch.php') {
            const which: Id = url.searchParams.get('q')!.includes('NOT licenseurl') ? 'open' : 'closed';
            return route.fulfill({ json: { response: { docs: [{ identifier: which, licenseurl: RELEASES[which].licenseurl }] } }, headers: CORS });
        }
        if (kind === 'metadata') return route.fulfill({ json: { files: RELEASES[id as Id].files }, headers: CORS });
        return route.fulfill({ body: mp3(40), contentType: 'audio/mpeg', headers: CORS });
    });
    return asked;
}

const rows = (page: Page) => page.locator('[data-sound]');
const shelf = (page: Page) => page.getByRole('region', { name: 'Library' });
async function openShelf(page: Page) {
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
}

test('a free song is found, heard, kept with its licence, and there without the web', async ({ page }) => {
    const asked = await beTheArchive(page);
    await hearThePage(page);
    await page.goto('/');
    await openShelf(page);
    const field = shelf(page).getByRole('searchbox');
    await field.fill('night');
    await page.waitForTimeout(600);
    // Nothing typed leaves this computer before the person asks for it.
    expect(asked).toEqual([]);
    await shelf(page).getByRole('button', { name: 'Find free songs' }).click();

    // What may be played anywhere comes first; the other says what it may not.
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).first()).toContainText('Open Night');
    await expect(row(page, 'Open Night')).not.toContainText('No ');
    await expect(row(page, 'Closed Night')).toContainText('No paid shows');

    await row(page, 'Open Night').click({ position: { x: 200, y: 20 } });
    await expect.poll(() => heard(page)).toBeGreaterThan(0.02);
    await expect(shelf(page)).toContainText('Credit Lea');
    await row(page, 'Open Night').getByRole('button', { name: 'Keep Open Night' }).click();
    // It stays where it was found, and is a sound of the folder now.
    await expect(shelf(page).getByRole('button', { name: 'Keep Open Night' })).toHaveCount(0);
    await expect(rows(page).first()).toContainText('Open Night');
    await expect(rows(page)).toHaveCount(2);

    // Without the web it is there, also after a reload, and says its licence.
    await page.unroute('https://archive.org/**');
    await page.route('https://archive.org/**', (route) => route.abort());
    await page.reload();
    await openShelf(page);
    await expect(rows(page)).toHaveCount(1);
    await row(page, 'Open Night').click({ position: { x: 200, y: 20 } });
    await expect.poll(() => heard(page)).toBeGreaterThan(0.02);
    await expect(shelf(page)).toContainText('CC BY 4.0');
    await field.fill('night');
    await expect(shelf(page)).toContainText('Free songs cannot be reached');
    await expect(rows(page)).toHaveCount(1);
});

test('a free song let go on the canvas is kept and plays there', async ({ page }) => {
    await beTheArchive(page);
    await page.goto('/');
    await openShelf(page);
    await shelf(page).getByRole('searchbox').fill('night');
    await shelf(page).getByRole('button', { name: 'Find free songs' }).click();
    await row(page, 'Open Night').dragTo(page.locator('[data-surface-root="canvas"]'), { targetPosition: { x: 260, y: 120 } });
    await expect.poll(async () => (await patch(page)).players).toEqual(['player Lea---Open-Night.mp3']);
    await shelf(page).getByRole('searchbox').fill('');
    await expect(rows(page)).toHaveCount(1);
});
