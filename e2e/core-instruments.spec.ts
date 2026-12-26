import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { openCard } from './helpers/openCard';
import { bootCore, endPlaying, loudness, showArrangement, showCanvas } from './journeys/coreSupport';

/**
 * A recorded instrument the way a person comes by it: its name typed on the
 * canvas, played, and turned into another one on its card
 * (`src/core/recorded.ts`). On the page's own engine.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { kind: string }>; wires: Map<string, string> } } } };
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const field = (page: Page) => page.getByRole('combobox', { name: 'Say what you want' });
const loaded = (page: Page, id: string) => expect(card(page, id).locator('[data-sound]')).toHaveCount(0, { timeout: 30_000 });
/** The kind of a node, and what its notes and the speaker are wired to. */
const holds = (page: Page, id: string) => page.evaluate((id) => {
    const { nodes, wires } = (window as unknown as Core).__ojCore.session.patch;
    return { kind: nodes.get(id)?.kind, notes: wires.get(`${id}.notes`), heard: [...wires.values()].includes(`${id}.audio`) };
}, id);

/** A card that has come to rest: it steps aside for others when it is new. */
async function still(page: Page, id: string): Promise<void> {
    let last = '';
    await expect.poll(async () => { const now = JSON.stringify(await card(page, id).boundingBox()); const rests = now === last; last = now; return rests; }, { intervals: [150] }).toBe(true);
}
/** How bright the brightest string of an instrument is. */
const glow = (page: Page, id: string) => card(page, id).locator('[data-played-body] path').evaluateAll((paths) => Math.max(...paths.map((path) => Number((path as SVGPathElement).style.getPropertyValue('--lit') || 0))));

async function type(page: Page, words: string): Promise<void> {
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    await page.keyboard.press('Control+k');
    await field(page).fill(words);
}

test('a piano that is typed is the recorded one, plays at once, and becomes a violin on its card in one step', async ({ page }) => {
    await page.goto('/?core=web');
    await type(page, 'piano');
    await expect(page.getByRole('option').first()).toHaveText(/^Piano/);
    await page.keyboard.press('Enter');
    await expect(card(page, 'piano')).toBeVisible();
    const { notes } = await holds(page, 'piano');
    expect(await holds(page, 'piano')).toEqual({ kind: 'instrument.piano', notes, heard: true });
    expect(notes).toBeTruthy();
    await loaded(page, 'piano');
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.005);
    await page.keyboard.up('KeyZ');

    await openCard(page, 'piano');
    await card(page, 'piano').getByRole('button', { name: /^piano plays Piano/ }).click();
    await card(page, 'piano').getByRole('option', { name: 'Violin' }).click();
    await expect(card(page, 'piano').locator('.oj-node__title')).toHaveText('Violin');
    expect(await holds(page, 'piano')).toEqual({ kind: 'instrument.violin', notes, heard: true });
    await page.keyboard.press('Control+z');
    await expect(card(page, 'piano').locator('.oj-node__title')).toHaveText('Piano');
    expect(await holds(page, 'piano')).toEqual({ kind: 'instrument.piano', notes, heard: true });
});

test('instruments are tried one after the other by their pictures, each is heard, and the letters go on playing', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const synth = card(page, 'synth');
    const pictures = synth.getByRole('listbox');
    const quiet = () => expect.poll(() => loudness(page), { timeout: 15_000 }).toBeLessThan(0.0005);
    const sounds = () => expect.poll(() => loudness(page), { intervals: [20], timeout: 15_000 }).toBeGreaterThan(0.001);
    await openCard(page, 'synth');
    const before = (await synth.boundingBox())!;
    await synth.getByRole('button', { name: /^synth plays Synth/ }).click();
    await expect(pictures.getByRole('option')).toHaveCount(37);
    await still(page, 'synth');

    // They stand on the card, clear of the transport, with no keyboard on.
    await expect.poll(async () => { const room = (await synth.boundingBox())!; return room.y + room.height - (await page.locator('.oj-transport').boundingBox())!.y; }).toBeLessThan(0);
    const box = (await synth.boundingBox())!;
    const wall = (await synth.locator('.core-voice-picker__things').boundingBox())!;
    expect(wall.x + wall.width).toBeLessThan(box.x + box.width);
    for (const name of ['Marimba', 'Drums', 'Pipe organ']) {
        await quiet();
        await pictures.getByRole('option', { name, exact: true }).click();
        await sounds();
        await expect(pictures.getByRole('option', { selected: true })).toHaveText(name);
    }
    // The song has nothing of it.
    await expect(page.getByTestId('ink')).toHaveCount(0);

    await quiet();
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await sounds();
    await pictures.getByRole('option', { name: 'Flute' }).click();
    await page.keyboard.up('KeyZ');
    await expect(pictures).toBeVisible();
    // A press on the name puts them away, and the card goes back to where it stood.
    await synth.getByRole('button', { name: /^synth plays Flute/ }).click();
    await expect(pictures).toHaveCount(0);
    await still(page, 'synth');
    expect((await synth.boundingBox())!.width).toBeCloseTo(before.width, 0);
});

test('drums that are typed are hit on their card, each drum with a sound', async ({ page }) => {
    await page.goto('/?core=web');
    await type(page, 'drums');
    // The kit is fetched now: its card says so from the moment it is there, or a first hit would be silent without a word.
    const says = page.evaluate(() => new Promise<boolean>((resolve) => {
        new MutationObserver((_, watch) => {
            const drums = document.querySelector('[data-canvas-node-root="drums"]');
            if (!drums) return;
            watch.disconnect();
            resolve(drums.querySelector('[data-sound="loading"]') !== null);
        }).observe(document.body, { childList: true, subtree: true });
    }));
    await page.keyboard.press('Enter');
    expect(await says).toBe(true);
    await expect(card(page, 'drums')).toBeVisible();
    expect((await holds(page, 'drums')).kind).toBe('instrument.drums');
    await loaded(page, 'drums');
    // The bell of the ride and the shaker have keys of their own in the recorded kit.
    for (const drum of ['Kick', 'Ride', 'Shaker']) {
        await expect.poll(() => loudness(page), { timeout: 15_000 }).toBeLessThan(0.0005);
        const box = (await card(page, 'drums').locator(`[data-drum="${drum}"]`).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await expect.poll(() => loudness(page), { intervals: [20], message: drum }).toBeGreaterThan(0.001);
        await page.mouse.up();
    }
});

test('a guitar is strummed on its card with no keyboard, what is played is drawn in the timeline, and the song is seen on its strings', async ({ page }) => {
    await page.goto('/?core=web');
    await type(page, 'acoustic guitar');
    await page.keyboard.press('Enter');
    const guitar = () => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes].find(([, { kind }]) => kind === 'instrument.acoustic-guitar')?.[0] ?? '');
    await expect.poll(guitar).not.toBe('');
    const id = await guitar();
    await expect(card(page, id)).toBeVisible();
    await loaded(page, id);
    await showArrangement(page);
    await still(page, id);
    // Out from under the timeline.
    await page.mouse.move(20, 300);
    await page.mouse.wheel(0, (await card(page, id).boundingBox())!.y - 110);
    await still(page, id);
    const strings = card(page, id).locator('[data-played-body]');
    const at = async (x: number, y: number) => { const box = (await strings.boundingBox())!; return [box.x + box.width * x, box.y + box.height * y] as const; };
    const before = (await card(page, id).boundingBox())!;
    // Over the neck the fingers lie where they would press, before anything sounds, and the chord says its name.
    await page.mouse.move(...await at(0.3, 0.06));
    await expect(strings.locator('text')).toHaveText(/^[A-G]m?$/);
    expect(await loudness(page)).toBeLessThan(0.001);
    await page.mouse.down();
    await page.mouse.move(...await at(0.3, 0.97), { steps: 4 });
    await page.mouse.up();
    // It rings on when the hand has gone, and the card stays where it is.
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    expect(await card(page, id).boundingBox()).toEqual(before);
    // All six strings are drawn in its lane.
    await expect(page.locator('.arrangement-ink__notes > *')).toHaveCount(6);
    await page.mouse.move(5, 300);
    await expect(strings.locator('text')).toHaveCount(0);
    await expect.poll(() => glow(page, id), { timeout: 10_000 }).toBeLessThan(0.05);
    // Played back, the same strings swing.
    await endPlaying(page);
    await page.keyboard.press('Space');
    await expect.poll(() => glow(page, id)).toBeGreaterThan(0.3);
    await page.keyboard.press('Space');
});
