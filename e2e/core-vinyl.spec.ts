import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { hearThePage, heard, row } from './helpers/shelf';

/** The side of a record becomes songs (`src/side/`): cut in its pauses, named by its sleeve, and kept in the folder Songs. */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

/** Songs of 200, 240 and 180 seconds, each with a pause after it, over a groove that begins after a second. */
const LONG = [200, 240, 180];
function side(songs: readonly number[]): Buffer {
    const rate = 8000;
    const pause = 2;
    const frames = (5 + songs.reduce((sum, seconds) => sum + seconds + pause, 0)) * rate;
    const wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + frames * 2, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(frames * 2, 40);
    const ends = songs.map((_, n) => 5 + songs.slice(0, n + 1).reduce((sum, seconds) => sum + seconds + pause, 0) - pause);
    for (let n = rate, song = 0; n < frames; n++) {
        const at = n / rate;
        while (song < songs.length - 1 && at >= ends[song]! + pause) song++;
        const sounds = at >= ends[song]! - songs[song]! && at < ends[song]!;
        const beat = Math.exp(-((at * 2) % 1) * 4);
        wav.writeInt16LE(Math.round((Math.random() - 0.5) * 60 + (sounds ? Math.sin(at * 6.283 * (180 + song * 60)) * (4000 + 9000 * beat) * (0.6 + 0.4 * Math.sin(at / 17)) : 0)), 44 + n * 2);
    }
    return wav;
}

const release = { id: 'fog-1', title: 'Fog', date: '1998-04-20', 'track-count': 5, 'artist-credit': [{ name: 'Lea' }], media: [{ format: '12" Vinyl', 'track-count': 5 }] };
const tracks = [['A1', 'Ufer', 100], ['A2', 'Tide', 100], ['B1', 'Nacht', 201], ['B2', 'Nebel', 241], ['B3', 'Salz', 180]].map(([number, title, seconds]) => ({ number, title, length: Number(seconds) * 1000, 'artist-credit': [{ name: 'Lea' }] }));

async function openShelf(page: Page) {
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
}

test('the side of a record becomes songs with their names, cut in its pauses', async ({ page }) => {
    await hearThePage(page);
    await page.route('https://musicbrainz.org/**', (route) => route.fulfill({ json: route.request().url().includes('/fog-1?') ? { ...release, media: [{ position: 1, tracks }] } : { releases: [release] } }));
    await page.goto('/');
    await openShelf(page);
    await page.locator('[data-core-library-files]').setInputFiles({ name: 'Record.wav', mimeType: 'audio/wav', buffer: side(LONG) });
    await expect(row(page, 'Record')).toBeVisible({ timeout: 15_000 });
    await row(page, 'Record').click();
    await page.getByRole('button', { name: 'Split into songs' }).click();

    const panel = page.getByRole('region', { name: 'Split into songs' });
    await expect(panel.getByRole('slider')).toHaveCount(3, { timeout: 15_000 });
    await panel.getByLabel('Artist and album').fill('lea fog');
    await panel.getByRole('button', { name: 'Fog, Lea' }).click();
    // The side that fits is the second one.
    await expect(panel.getByRole('button', { name: 'B', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByLabel('Title of song 2')).toHaveValue('Nebel');
    await expect(panel.getByRole('slider', { name: 'Where song 2 begins' })).toHaveAttribute('aria-valuetext', '3:26');

    // A song is heard, and called something else by hand.
    await panel.getByRole('button', { name: 'Hear song 2' }).click();
    await expect.poll(() => heard(page)).toBeGreaterThan(0.02);
    // The same button stops it.
    const hear = panel.getByRole('button', { name: 'Hear song 2' });
    await expect(hear).toHaveAttribute('aria-pressed', 'true');
    await hear.click();
    await expect(hear).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => heard(page)).toBeLessThan(0.001);
    await panel.getByLabel('Title of song 3').fill('Salz II');
    // One line away and there again, and nothing else: the canvas keeps its cards.
    const cards = await page.locator('[data-core-key]').count();
    await panel.getByRole('slider', { name: 'Where song 3 begins' }).press('Delete');
    await expect(panel.getByRole('slider')).toHaveCount(2);
    await page.keyboard.press('Control+z');
    await expect(panel.getByLabel('Title of song 3')).toHaveValue('Salz II');
    // A line follows the hand, and goes back as one step.
    const line = panel.getByRole('slider', { name: 'Where song 2 begins' });
    const box = (await line.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 60);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + 60, { steps: 4 });
    await page.mouse.up();
    await expect(line).not.toHaveAttribute('aria-valuetext', '3:26');
    await line.press('Control+z');
    await expect(line).toHaveAttribute('aria-valuetext', '3:26');
    await expect(page.locator('[data-core-key]')).toHaveCount(cards);
    // Closed by mistake, it is as it was.
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await page.keyboard.press('Control+b');
    await row(page, 'Record').click();
    await page.getByRole('button', { name: 'Split into songs' }).click();

    await panel.getByRole('button', { name: 'Keep 3 songs' }).click();
    await expect(panel).toHaveCount(0, { timeout: 20_000 });
    for (const [name, length] of [['Nacht', '3:21'], ['Nebel', '4:01'], ['Salz II', '3:01']] as const) {
        await expect(row(page, name)).toContainText('Lea');
        await expect(row(page, name)).toContainText(length);
    }
});

test('a single is split from the library too, where its recorder no longer knows its take', async ({ page }) => {
    await page.goto('/');
    await openShelf(page);
    await page.locator('[data-core-library-files]').setInputFiles([{ name: 'Single.wav', mimeType: 'audio/wav', buffer: side([160, 170]) }, { name: 'Song.wav', mimeType: 'audio/wav', buffer: side([240]) }]);
    const split = page.getByRole('button', { name: 'Split into songs' });
    await row(page, 'Single').click();
    await expect(split).toBeVisible();
    await row(page, 'Song').click();
    await expect(split).toHaveCount(0);
});
