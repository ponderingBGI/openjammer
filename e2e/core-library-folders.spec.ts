import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { A_MINOR, madeSong } from './helpers/madeSong';
import { heard, hearThePage, mp3, patch, row, tone } from './helpers/shelf';
import { loudness } from './journeys/coreSupport';

/**
 * A person's own folders on the shelf (`src/store/folderStore.ts`): listed and
 * heard where they lie, found by the names of their folders, and copied into
 * the project only when they are used. A folder of the browser's own files
 * stands in for the one a person picks: the system's dialog cannot be driven.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const FILES = [
    ['Drums/Kicks/Kick Velvet.wav', 60, 0.6],
    ['Drums/Kicks/Kick Hall.wav', 50, 0.8],
    ['Drums/01/Hat.wav', 9_000, 0.1],
    ['Songs/Night Bus.wav', 220, 12],
    ['.trash/Old.wav', 100, 0.2],
    ['Songs/cover.jpg', 100, 0.1],
] as const;

const rows = (page: Page) => page.locator('[data-sound]');
const tag = (page: Page, name: string) => page.getByRole('region', { name: 'Library' }).getByRole('button', { name, exact: true });

async function openShelf(page: Page) {
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
}

/** Put a sound into the folder, as another program would. */
const putFile = (page: Page, path: string, bytes: Buffer) => page.evaluate(async ([to, base64]) => {
    const steps = to!.split('/');
    let folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('My Samples', { create: true });
    for (const step of steps.slice(0, -1)) folder = await folder.getDirectoryHandle(step, { create: true });
    const file = await (await folder.getFileHandle(steps.at(-1)!, { create: true })).createWritable();
    await file.write(Uint8Array.from(atob(base64!), (char) => char.charCodeAt(0)));
    await file.close();
}, [path, bytes.toString('base64')]);
const inFolder = (page: Page) => page.evaluate(async () => {
    const names: string[] = [];
    for await (const name of (await (await navigator.storage.getDirectory()).getDirectoryHandle('My Samples')).keys()) names.push(name);
    return names.sort();
});

test.beforeEach(async ({ page }) => {
    await hearThePage(page);
    await page.addInitScript(() => {
        window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('My Samples');
    });
    await page.goto('/');
    for (const [path, hz, seconds] of FILES) await putFile(page, path, tone(hz, seconds));
    await openShelf(page);
    await page.getByRole('button', { name: 'Add folder' }).click();
    await expect(rows(page)).toHaveCount(4);
});

test('a folder is listed, narrowed by a tag, heard, used on the canvas and there after a reload', async ({ page }) => {
    const before = await patch(page);
    await tag(page, 'kicks').click();
    await expect(rows(page)).toHaveCount(2);
    await tag(page, 'kicks').click();
    await tag(page, 'songs').click();
    await expect(rows(page)).toHaveCount(1);

    // Heard from its middle, and nothing of the project changes.
    const song = row(page, 'Night Bus');
    await expect(song).toContainText('12');
    await song.click({ position: { x: 60, y: 20 } });
    await expect.poll(() => heard(page)).toBeGreaterThan(0.1);
    await song.click({ position: { x: 200, y: 20 } });
    await expect.poll(() => heard(page)).toBeLessThan(0.001);
    expect(await patch(page)).toEqual(before);
    await tag(page, 'songs').click();

    // Let go on the canvas it is what that file would be from anywhere.
    await row(page, 'Kick Velvet').dragTo(page.locator('[data-surface-root="canvas"]'), { targetPosition: { x: 260, y: 120 } });
    await expect.poll(async () => (await patch(page)).samples).toEqual(['sample Kick-Velvet.wav']);
    await expect.poll(async () => (await patch(page)).wires).toContain('sample.audio');
    const fire = page.getByRole('button', { name: 'sample: fire play' });
    await expect(async () => {
        await fire.click();
        expect(await loudness(page)).toBeGreaterThan(0.005);
    }).toPass();
    // It is in the project and in the folder, and stands on the shelf once.
    await expect(rows(page)).toHaveCount(4);
    await expect(row(page, 'Kick Velvet')).toHaveCount(1);

    // A track and a card take a row as they take a file.
    await row(page, 'Night Bus').dragTo(page.locator('[data-surface-root="arrangement"]'), { targetPosition: { x: 500, y: 200 } });
    await expect(page.locator('.arrangement-clip')).toHaveCount(1);
    await row(page, 'Hat').dragTo(page.locator('[data-canvas-node-root="sample"] [data-sample-state]'));
    await expect.poll(async () => (await patch(page)).samples).toEqual(['sample Hat.wav']);

    await page.reload();
    await openShelf(page);
    await expect(rows(page)).toHaveCount(4);
    await row(page, 'Night Bus').click();
    await expect.poll(() => heard(page)).toBeGreaterThan(0.1);
});

test('a song whose file says no tempo gets one as it is looked at, and is found by it', async ({ page }) => {
    await putFile(page, 'Songs/Late Light.wav', madeSong(126, 40));
    await page.reload();
    await openShelf(page);
    const song = row(page, 'Late Light');
    await expect(song.getByLabel('126 BPM')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('region', { name: 'Library' }).getByRole('searchbox').fill('120-126');
    await expect(rows(page)).toHaveCount(1);
    // It is kept.
    await page.reload();
    await openShelf(page);
    await expect(song.getByLabel('126 BPM')).toBeVisible({ timeout: 1000 });
});

test('a song another program puts into the folder is there within seconds, with its tempo and its key', async ({ page }) => {
    // Written in two parts, as a slow copy is.
    const bytes = madeSong(124, 40, 0, A_MINOR);
    await putFile(page, 'Songs/New/Low Tide.wav', bytes.subarray(0, bytes.length / 2));
    const song = row(page, 'Low Tide');
    await expect(song).toBeVisible({ timeout: 5000 });
    await putFile(page, 'Songs/New/Low Tide.wav', bytes);
    await expect(song).toContainText('40s', { timeout: 8000 });
    await expect(song.getByLabel('124 BPM')).toBeVisible({ timeout: 30_000 });
    await expect(song.locator('.sound-row__key')).toHaveText('Am');
    // Found by it too, as a DJ counts it.
    await page.getByRole('region', { name: 'Library' }).getByRole('searchbox').fill('8A');
    await expect(rows(page)).toHaveCount(1);
});

test('what is said of a sound stays with it when it moves, and new files show by themselves', async ({ page }) => {
    await row(page, 'Hat').click();
    await row(page, 'Kick Hall').click({ modifiers: ['Control'] });
    await page.keyboard.press('F2');
    await page.keyboard.type(' #friday');
    await page.keyboard.press('Enter');
    await tag(page, 'friday').click();
    await expect(rows(page)).toHaveCount(2);
    await tag(page, 'friday').click();

    await putFile(page, 'Tops/Hat.wav', tone(9_000, 0.1));
    await putFile(page, 'Tops/Ride.wav', tone(5_000, 0.3));
    await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('My Samples')).getDirectoryHandle('Drums')).removeEntry('01', { recursive: true }));
    await page.reload();
    await openShelf(page);
    await expect(rows(page)).toHaveCount(5);
    await tag(page, 'friday').click();
    await expect(rows(page)).toHaveCount(2);
    await tag(page, 'tops').click();
    await expect(rows(page)).toHaveCount(1);
    await expect(row(page, 'Hat')).toHaveCount(1);
});

test('a sound of the project is kept in the folder by dragging it there', async ({ page }) => {
    await page.locator('[data-core-library-files]').setInputFiles({ name: 'Take.wav', mimeType: 'audio/wav', buffer: tone(300, 0.5) });
    await expect(rows(page)).toHaveCount(5);
    await row(page, 'Take').dragTo(tag(page, 'My Samples'));
    await expect.poll(() => inFolder(page)).toContain('Take.wav');
    await expect(rows(page)).toHaveCount(5);
});

test('what was just heard is kept in the folder by dragging it there from the speaker', async ({ page }) => {
    await page.locator('.speaker-node').getByText('Speaker').first().click();
    await page.evaluate(async () => {
        const { session } = (window as unknown as { __ojCore: { session: { request(line: string): Promise<unknown> } } }).__ojCore;
        await session.request('note keys on 60 0.9');
        await new Promise((done) => { setTimeout(done, 400); });
        await session.request('note keys off 60');
    });
    const strip = page.locator('.speaker-node [data-heard]');
    await expect(strip.locator('.heard__wave')).toHaveAttribute('d', /\d/);
    await page.waitForTimeout(1000);
    // By its edge: the shelf lies over the rest of it.
    await strip.dragTo(tag(page, 'My Samples'), { sourcePosition: { x: 10, y: 19 } });
    await expect.poll(() => inFolder(page)).toContain('Phrase.wav');
    await expect(row(page, 'Phrase')).toHaveCount(1);
});

test('a song goes on a player with its file as it was made, and is a sound of the project like any other', async ({ page }) => {
    await putFile(page, 'Songs/Long Way.mp3', mp3(24));
    await page.reload();
    await openShelf(page);
    const song = row(page, 'Long Way');
    await song.dragTo(page.locator('[data-surface-root="canvas"]'), { targetPosition: { x: 260, y: 120 } });
    await expect.poll(async () => (await patch(page)).players).toEqual(['player Long-Way.mp3']);
    await expect(page.locator('[data-canvas-node-root="player"] .song-deck')).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await expect(page.locator('.addon-ask')).toHaveCount(0);

    // It stands on the shelf once: drawn, heard from its middle, and used again with Enter.
    await expect(song).toHaveCount(1);
    await expect(song.locator('.sound-row__wave path').first()).not.toHaveAttribute('d', /^M0 11\.4H/);
    await song.click({ position: { x: 60, y: 20 } });
    await expect.poll(() => heard(page)).toBeGreaterThan(0.02);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await patch(page)).players.length).toBe(2);
    expect((await patch(page)).players[1]).toMatch(/ Long-Way\.mp3$/);
});

test('an MP3 the project keeps stays one, and a sample reads a WAV of it', async ({ page }) => {
    await page.locator('[data-core-library-files]').setInputFiles({ name: 'Rain.mp3', mimeType: 'audio/mpeg', buffer: mp3(14) });
    const rain = row(page, 'Rain');
    await expect(rain).toContainText('14');
    await expect(rain.locator('.sound-row__wave path').first()).not.toHaveAttribute('d', /^M0 11\.4H/);
    await rain.click({ position: { x: 60, y: 20 } });
    await expect.poll(() => heard(page)).toBeGreaterThan(0.02);
    await row(page, 'Hat').dragTo(page.locator('[data-surface-root="canvas"]'), { targetPosition: { x: 260, y: 120 } });
    await expect.poll(async () => (await patch(page)).samples).toEqual(['sample Hat.wav']);
    await rain.dragTo(page.locator('[data-canvas-node-root="sample"] [data-sample-state]'));
    await expect.poll(async () => (await patch(page)).samples).toEqual(['sample Rain.wav']);
});
