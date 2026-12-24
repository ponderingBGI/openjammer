import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { heard, hearThePage, row, tone } from './helpers/shelf';

/**
 * Lists of songs on the shelf (`src/songs/lists.ts`): which of them are here,
 * which are not, and that one is here as soon as its file is.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const rows = (page: Page) => page.locator('[data-sound]');
const names = (page: Page) => rows(page).evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')));
const button = (page: Page, name: string | RegExp) => page.getByRole('region', { name: 'Library' }).getByRole('button', { name, exact: true });

const putFile = (page: Page, name: string, bytes: Buffer) => page.evaluate(async ([to, base64]) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Music', { create: true });
    const file = await (await folder.getFileHandle(to!, { create: true })).createWritable();
    await file.write(Uint8Array.from(atob(base64!), (char) => char.charCodeAt(0)));
    await file.close();
}, [name, bytes.toString('base64')]);
async function openShelf(page: Page) {
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
}

test.beforeEach(async ({ page }) => {
    await hearThePage(page);
    await page.addInitScript(() => {
        window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Music');
    });
    await page.goto('/');
    await putFile(page, 'Lea - Nacht.wav', tone(220, 61));
    await putFile(page, 'Mo - Fog.wav', tone(330, 61));
    await openShelf(page);
    await page.getByRole('button', { name: 'Add folder' }).click();
    await expect(row(page, 'Nacht')).toContainText('Lea');
    await expect(row(page, 'Fog')).toContainText('Mo');
});

test('a playlist shows what is here and where to buy the rest, and a song that comes is there at once', async ({ page }) => {
    await page.locator('[data-core-library-files]').setInputFiles({ name: 'Friday.csv', mimeType: 'text/csv', buffer: Buffer.from('Track name,Artist name\nUfer,Sven\nNacht (Remastered),Lea\nTide,Else\n') });
    await expect(button(page, /^Friday/)).toHaveAttribute('aria-pressed', 'true');
    expect(await names(page)).toEqual(['Ufer, Sven', 'Nacht, Lea', 'Tide, Else']);
    await expect(page.locator('.is-lacking')).toHaveCount(2);

    // What is here is heard; of the others it says where to buy them, from the artist first where their shop is known.
    const asked: string[] = [];
    await page.route('https://musicbrainz.org/**', (route) => {
        const { pathname, searchParams } = new URL(route.request().url());
        asked.push(searchParams.get('query') ?? pathname);
        const sven = searchParams.get('query')?.includes('sven') ? [{ title: 'Ufer', 'artist-credit': [{ name: 'Sven', artist: { id: '1' } }] }] : [];
        return route.fulfill({ json: pathname.includes('/artist/') ? { relations: [{ type: 'bandcamp', url: { resource: 'https://sven.bandcamp.com/' } }] } : { recordings: sven } });
    });
    await row(page, 'Nacht').click({ position: { x: 60, y: 20 } });
    await expect.poll(() => heard(page)).toBeGreaterThan(0.05);
    await row(page, 'Ufer').click();
    await expect.poll(() => heard(page)).toBeLessThan(0.001);
    const opened = page.context().waitForEvent('page');
    await page.context().route(/bandcamp\.com/, (route) => route.fulfill({ body: 'shop' }));
    await expect(page.locator('.is-own')).toHaveText('Bandcamp');
    await button(page, 'Bandcamp').click();
    expect((await opened).url()).toBe('https://sven.bandcamp.com/');
    await row(page, 'Tide').click();
    const search = page.context().waitForEvent('page');
    await button(page, 'Bandcamp').click();
    expect((await search).url()).toBe('https://bandcamp.com/search?q=Else%20Tide&item_type=t');
    await expect.poll(() => asked.filter((one) => one.includes('else'))).toHaveLength(1);

    await button(page, /^not here/).click();
    await expect(rows(page)).toHaveCount(2);
    await putFile(page, 'Sven - Ufer.wav', tone(440, 61));
    await expect(rows(page)).toHaveCount(1, { timeout: 5000 });
    await button(page, /^not here/).click();
    await expect(row(page, 'Ufer')).not.toHaveClass(/is-lacking/);

    // It is kept, and taken away with one undo to bring it back.
    await page.reload();
    await openShelf(page);
    await button(page, 'Friday').click();
    await expect(rows(page)).toHaveCount(3);
    await button(page, 'Take Friday off the shelf').click();
    await expect(button(page, 'Friday')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(button(page, 'Friday')).toBeVisible();
});

test('a set list that was copied is a list, and one let go on the canvas opens the shelf', async ({ page }) => {
    await page.evaluate(() => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text', '1. Mo - Fog\n2. Else - Tide\n');
        document.querySelector('[data-core-library]')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    await expect(button(page, /^Set list/)).toBeVisible();
    expect(await names(page)).toEqual(['Fog, Mo', 'Tide, Else']);
    await page.keyboard.press('Control+b');
    await expect(rows(page)).toHaveCount(0);

    await page.evaluate(() => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['#EXTM3U\nMo - Fog.wav\n'], 'Late.m3u'));
        const canvas = document.querySelector('.node-canvas')!;
        for (const type of ['dragenter', 'dragover', 'drop']) canvas.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true, clientX: 300, clientY: 500 }));
    });
    await expect(button(page, /^Late/)).toHaveAttribute('aria-pressed', 'true');
    expect(await names(page)).toEqual(['Fog, Mo']);
});
