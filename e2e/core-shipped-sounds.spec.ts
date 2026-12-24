import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { unpackKinds } from '../src/core/web/webAssets';
import { expect, test } from './helpers/coreTest';
import { assertAudiblePeak, decodeWav } from './helpers/audio';
import { keyboardOn } from './helpers/keyboardOn';
import { newFromExample } from './helpers/newFromExample';
import { loudness, openCoreStarter, showCanvas } from './journeys/coreSupport';

/**
 * An instrument that ships with a recorded sound, on the page's own engine:
 * its sound is fetched when the instrument is put in, the card says so
 * meanwhile, and the browser keeps it, so a reload and another project play
 * it with no network.
 */

const FOLDER = join(import.meta.dirname, '..', 'public', 'core-web');
const STAGED = existsSync(join(FOLDER, 'index.json'));
test.skip(!STAGED, 'the engine for a page is not staged: run `bun run build:core-web`');

type Staged = { file: string; sha256: string };
type Index = { sounds: Staged[]; kinds: { file: string; parts: Parameters<typeof unpackKinds>[1] } };
const index: Index | null = STAGED ? JSON.parse(readFileSync(join(FOLDER, 'index.json'), 'utf8')) : null;
const kinds = index ? await unpackKinds(new Uint8Array(readFileSync(join(FOLDER, index.kinds.file))).buffer, index.kinds.parts) : [];

/** The first instrument made of a patch that names a sound that ships: played by notes, heard at `audio`. */
const instrument = kinds.find(({ manifest, inside }) => index!.sounds.some(({ sha256 }) => inside?.includes(sha256)) && /^in\s+notes\b/m.test(manifest) && /^out\s+audio\b/m.test(manifest))?.id;
test.skip(!instrument, 'no shipped instrument names a sound yet');

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const pill = (page: Page) => card(page, 'piano').locator('[data-sound]');
const SOUNDS = '**/core-web/sounds/*';

/** The sounds the page asks its origin for, as they are asked. */
function asked(page: Page): string[] {
    const urls: string[] = [];
    page.on('request', (request) => {
        if (request.url().includes('/core-web/sounds/')) urls.push(request.url());
    });
    return urls;
}

async function edit(page: Page, lines: string[]): Promise<void> {
    expect(await page.evaluate((said) => (window as unknown as Core).__ojCore.session.edit(said).then(({ ok }) => ok), lines)).toBe(true);
}

/** The app's first patch with the instrument in place of its synth. */
async function withInstrument(page: Page): Promise<void> {
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await edit(page, [
        `node piano ${instrument}`, 'unwire out.audio', 'wire keys.notes -> piano.notes', 'wire piano.audio -> out.audio', 'layout node piano place x=420 y=330',
    ]);
    await expect(card(page, 'piano')).toBeVisible();
    await showCanvas(page);
}

/** Played once its card no longer says that its sound is on its way: a key pressed before that is silent. */
async function heard(page: Page): Promise<void> {
    await expect(pill(page)).toHaveCount(0, { timeout: 30_000 });
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.005);
    await page.keyboard.up('KeyZ');
}

test('its sound is fetched when it is put in, is said to be on its way, and is not fetched again', async ({ page }, testInfo) => {
    const urls = asked(page);
    let go = () => {};
    const gate = new Promise<void>((resolve) => { go = resolve; });
    await page.route(SOUNDS, async (route) => {
        await gate;
        await route.continue();
    });
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(urls, 'nothing is fetched before an instrument needs it').toEqual([]);

    await withInstrument(page);
    await expect(pill(page)).toHaveAttribute('data-sound', 'loading');
    await expect(pill(page)).toContainText('Loading');
    await page.screenshot({ path: testInfo.outputPath('loading.png') });
    go();
    await expect(pill(page)).toHaveCount(0, { timeout: 30_000 });
    await heard(page);
    const once = urls.length;
    expect(new Set(urls).size).toBe(once);

    await page.reload();
    await expect(card(page, 'piano')).toBeVisible({ timeout: 30_000 });
    await expect(pill(page)).toHaveCount(0);
    await heard(page);
    expect(urls).toHaveLength(once);
});

test('with no network it says that the sound is not loaded, everything else plays, and it comes once the network is back', async ({ page }, testInfo) => {
    let up = false;
    await page.route(SOUNDS, (route) => (up ? route.continue() : route.abort()));
    await page.goto('/?core=web');
    await withInstrument(page);
    await expect(pill(page)).toHaveAttribute('data-sound', 'failed', { timeout: 10_000 });
    await expect(pill(page)).toContainText('Not loaded');
    await page.screenshot({ path: testInfo.outputPath('not-loaded.png') });
    up = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(pill(page)).toHaveCount(0, { timeout: 30_000 });
    await heard(page);
});

test('once here it plays with no network, after a reload and in another project', async ({ page, context }) => {
    test.setTimeout(120_000);
    const urls = asked(page);
    await page.goto('/?core=web');
    await withInstrument(page);
    await heard(page);
    // The reload is served by the worker the first load installed, as in J5.
    await page.evaluate(async () => void (await navigator.serviceWorker.ready));
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await context.addCookies([{ name: 'oj_e2e_origin_outage', value: '1', url: page.url(), httpOnly: true, sameSite: 'Strict' }]);
    expect((await context.request.get(page.url(), { failOnStatusCode: false })).status()).toBe(503);
    const once = urls.length;

    await page.reload();
    await expect(card(page, 'piano')).toBeVisible({ timeout: 30_000 });
    await heard(page);

    await newFromExample(page, 'Beat');
    await expect(card(page, 'arp')).toBeVisible({ timeout: 30_000 });
    await edit(page, ['unwire out.audio', `node piano ${instrument}`, 'wire arp.notes -> piano.notes', 'wire piano.audio -> out.audio']);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.005);
    await expect(pill(page)).toHaveCount(0);
    expect(urls).toHaveLength(once);
});

test('a song exported while the sound is on its way has it', async ({ page }) => {
    test.setTimeout(90_000);
    await page.route(SOUNDS, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        await route.continue();
    });
    await openCoreStarter(page, 'Paper Sketch');
    await edit(page, [`node piano ${instrument}`, 'wire t0.notes -> piano.notes', 'unwire t0-out.audio', 'unwire t1-out.audio', 'unwire t2-out.audio', 'wire piano.audio -> t0-out.audio']);
    await expect(pill(page)).toHaveAttribute('data-sound', 'loading');
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Export song' }).click();
    const chunks: Buffer[] = [];
    for await (const chunk of await (await download).createReadStream()) chunks.push(Buffer.from(chunk));
    const wav = Buffer.concat(chunks);
    assertAudiblePeak(decodeWav(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength)));
});
