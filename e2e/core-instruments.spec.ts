import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { openCard } from './helpers/openCard';
import { loudness, showCanvas } from './journeys/coreSupport';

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
    await card(page, 'piano').getByRole('menuitem', { name: 'Violin' }).click();
    await expect(card(page, 'piano').locator('.oj-node__title')).toHaveText('Violin');
    expect(await holds(page, 'piano')).toEqual({ kind: 'instrument.violin', notes, heard: true });
    await page.keyboard.press('Control+z');
    await expect(card(page, 'piano').locator('.oj-node__title')).toHaveText('Piano');
    expect(await holds(page, 'piano')).toEqual({ kind: 'instrument.piano', notes, heard: true });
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
