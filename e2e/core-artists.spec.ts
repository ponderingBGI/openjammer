import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { heard, hearThePage, mp3, patch, row, tone } from './helpers/shelf';

/**
 * The artists played most (`src/components/Artists`): what is heard is counted,
 * MusicBrainz is asked who they are, and a press opens their own page.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const artist = (page: Page, name: string) => page.locator(`[data-artist="${name}"]`);
const panel = (page: Page) => page.getByRole('region', { name: 'Artists' });

/** What was heard in earlier visits, in minutes of this month. */
const heardBefore = (page: Page, songs: Record<string, number>) => page.evaluate(async (all) => {
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const db = await new Promise<IDBDatabase>((done) => {
        const open = indexedDB.open('openjammer-plays');
        open.onupgradeneeded = () => open.result.createObjectStore('kept');
        open.onsuccess = () => done(open.result);
    });
    const store = db.transaction('kept', 'readwrite').objectStore('kept');
    for (const [words, minutes] of Object.entries(all)) {
        const [artist, title] = words.split('/');
        store.put({ heard: { [month]: minutes * 60 } }, `play:${words}`);
        store.put({ artist, title }, `who:${words}`);
    }
    await new Promise((done) => { store.transaction.oncomplete = done; });
    db.close();
}, songs);
const secondsOf = (page: Page, words: string) => page.evaluate(async (key) => {
    const db = await new Promise<IDBDatabase>((done) => { const open = indexedDB.open('openjammer-plays'); open.onsuccess = () => done(open.result); });
    const play = await new Promise<{ heard: Record<string, number> } | undefined>((done) => { const ask = db.transaction('kept').objectStore('kept').get(`play:${key}`); ask.onsuccess = () => done(ask.result); });
    db.close();
    return Object.values(play?.heard ?? {}).reduce((sum, one) => sum + one, 0);
}, words);

test('what is heard is counted, and each artist is paid on their own page', async ({ page, context }) => {
    test.setTimeout(90_000);
    const asked: string[] = [];
    await context.route('https://musicbrainz.org/**', (route) => {
        const url = new URL(route.request().url());
        asked.push(url.search);
        const query = url.searchParams.get('query') ?? '';
        const by = (id: string, name: string, title: string) => ({ title, 'artist-credit': [{ name, artist: { id, name } }] });
        const recordings = query.includes('Lea') || query.includes('lea') ? [by('1', 'Lea', 'Nacht')] : query.includes('mo') ? [by('2', 'Mo', 'Fog'), by('3', 'Mo', 'Fog')] : [];
        const relations = [{ type: 'official homepage', url: { resource: 'https://lea.example/' } }, { type: 'bandcamp', url: { resource: 'https://lea.bandcamp.com/' } }];
        return route.fulfill({ json: url.pathname.includes('/artist/') ? { relations } : { recordings }, headers: { 'access-control-allow-origin': '*' } });
    });
    await context.route('https://*.bandcamp.com/**', (route) => route.fulfill({ body: 'shop' }));
    await hearThePage(page);
    await page.addInitScript(() => { window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Music'); });
    await page.goto('/');
    await page.evaluate(async (base64) => {
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Music', { create: true });
        const file = await (await folder.getFileHandle('Lea - Nacht.wav', { create: true })).createWritable();
        await file.write(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
        await file.close();
    }, tone(220, 61).toString('base64'));
    await heardBefore(page, { 'Lea/Nacht': 90, 'Mo/Fog': 30, 'Kai/Tide': 0.2 });
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });

    // Listened to in the library, it counts from then on.
    await page.keyboard.press('Control+b');
    await page.getByRole('button', { name: 'Add folder' }).click();
    await row(page, 'Nacht').click();
    await expect.poll(() => heard(page)).toBeGreaterThan(0.01);
    await page.waitForTimeout(6000);
    await row(page, 'Nacht').click();
    await expect.poll(() => secondsOf(page, 'Lea/Nacht'), { timeout: 15_000 }).toBeGreaterThan(90 * 60 + 3);
    expect(asked).toEqual([]);

    await page.getByRole('button', { name: 'Artists' }).click();
    await expect(artist(page, 'Lea')).toContainText('1 h 30 min');
    // A few seconds are no artist one plays, and a name that two artists have is nobody's page.
    await expect(panel(page).getByRole('option')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Add a page of Mo' })).toBeVisible({ timeout: 10_000 });
    const opened = context.waitForEvent('page');
    await page.getByRole('button', { name: 'Bandcamp of Lea' }).click();
    expect((await opened).url()).toBe('https://lea.bandcamp.com/');
    expect(asked.join(' ')).not.toMatch(/90|5400/);

    // An amount goes to those who can be paid; one more page, and both have a part.
    await page.getByRole('textbox', { name: 'Share' }).fill('20');
    await expect(artist(page, 'Lea')).toContainText('20');
    await page.getByRole('button', { name: 'Add a page of Mo' }).click();
    await page.getByRole('textbox', { name: 'Page of Mo' }).fill('mo.bandcamp.com');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Bandcamp of Mo' })).toBeVisible();
    await expect(artist(page, 'Lea')).toContainText('15');
    await expect(artist(page, 'Mo')).toContainText('5');
    await artist(page, 'Lea').click({ position: { x: 40, y: 20 } });
    await page.getByRole('button', { name: 'Paid Lea' }).click();
    await expect(artist(page, 'Lea')).toContainText('Paid');
    await page.screenshot({ path: test.info().outputPath('artists.png') });

    // All of it is there again, and without the internet.
    await context.route('https://musicbrainz.org/**', (route) => route.abort());
    await page.reload();
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
    await page.getByRole('button', { name: 'Artists' }).click();
    await expect(artist(page, 'Lea')).toContainText('Paid');
    await expect(page.getByRole('button', { name: 'Bandcamp of Lea' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Bandcamp of Mo' })).toBeVisible();
    await page.getByRole('region', { name: 'Artists' }).getByRole('button', { name: 'Library' }).click();
    await expect(row(page, 'Nacht')).toBeVisible();
});

test('a song on a Player is counted while it is heard', async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto('/');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
    await page.locator('[data-core-library-files]').setInputFiles({ name: 'Lea - Weißer Weg.mp3', mimeType: 'audio/mpeg', buffer: mp3(90) });
    await row(page, 'Lea').dragTo(page.locator('[data-surface-root="canvas"]'), { targetPosition: { x: 260, y: 120 } });
    await expect.poll(async () => (await patch(page)).players.length).toBe(1);
    const player = page.locator('[data-canvas-node-root="player"]');
    await expect(player.locator('.song-deck')).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    const hash = await page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('player')!.sets.get('song')!.split(':')[1]!);
    await page.waitForTimeout(6000);
    expect(await secondsOf(page, hash)).toBe(0);
    await player.locator('[data-player-press]').click();
    await page.waitForTimeout(8000);
    await player.locator('[data-player-press]').click();
    await expect.poll(() => secondsOf(page, hash), { timeout: 15_000 }).toBeGreaterThan(3);
    expect(await secondsOf(page, hash)).toBeLessThan(16);
    // Its name is as the file has it, not as the patch writes it.
    expect(await page.evaluate(async (key) => {
        const db = await new Promise<IDBDatabase>((done) => { const open = indexedDB.open('openjammer-plays'); open.onsuccess = () => done(open.result); });
        return new Promise((done) => { const ask = db.transaction('kept').objectStore('kept').get(`who:${key}`); ask.onsuccess = () => done(ask.result); });
    }, hash)).toMatchObject({ artist: 'Lea', title: 'Weißer Weg' });
});
