import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';
import { loudness, showCanvas } from './journeys/coreSupport';

/**
 * A looper is played with one button (`src/components/Nodes/drawn/LoopRing.tsx`):
 * record, close, lay over, and a ring for each layer. With a real mouse, on the
 * page's own engine, looping a tone that sounds by itself.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page) => page.locator('[data-canvas-node-root="loop"]');
const ring = (page: Page) => card(page).locator('.loop-ring');
const state = (page: Page, now: string) => expect(ring(page)).toHaveAttribute('data-looper-state', now, { timeout: 15_000 });
const edit = (page: Page, ...lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), lines);

async function withLooper(page: Page): Promise<void> {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node tone audio.sine freq=220', 'node loop audio.looper dry=0', 'wire tone.audio -> loop.audio', 'unwire out.audio', 'wire loop.audio -> out.audio', 'layout node loop place x=420 y=330')).toBe(true);
    await expect(card(page)).toBeVisible();
    await showCanvas(page);
    let last = NaN;
    await expect.poll(async () => { const { x } = (await card(page).boundingBox())!; const still = x === last; last = x; return still; }, { intervals: [150] }).toBe(true);
}

test('one button records, closes the loop, lays over it and plays it again; a ring silences its layer', async ({ page }) => {
    await withLooper(page);
    const press = page.locator('[data-looper-press]');
    const layer = (n: number) => page.locator(`[data-looper-layer="${n}"]`);
    // The first press also wakes the page's sound.
    await press.click();
    await state(page, '2');
    // Long enough that the layer laid over it below ends with the second press, not by coming round.
    await page.waitForTimeout(2000);
    await press.click();
    await state(page, '3');
    await expect(layer(1)).toBeVisible();
    // The tone itself does not pass (dry is 0): what sounds is the loop.
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    await layer(1).focus();
    await page.keyboard.press('Enter');
    await expect(layer(1)).toHaveAccessibleName('Layer 1, muted');
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    await page.keyboard.press('Enter');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);

    await press.click();
    await state(page, '4');
    await press.click();
    await state(page, '3');
    await expect(layer(2)).toBeVisible();
    await card(page).getByRole('button', { name: /Take the last layer away/ }).click();
    await expect(layer(2)).toHaveCount(0);

    await card(page).getByRole('button', { name: /Stop the loop/ }).click();
    await state(page, '5');
    await press.click();
    await state(page, '3');

    // A tap on Clear is a slip of the hand; a hold means it.
    const clear = card(page).getByRole('button', { name: /Hold to clear/ });
    await clear.click();
    await expect(layer(1)).toBeVisible();
    await clear.hover();
    await page.mouse.down();
    await state(page, '0');
    await page.mouse.up();
    await expect(layer(1)).toHaveCount(0);
});

test('an open looper keeps its ring near its top: only the sound and the pedal have sockets', async ({ page }) => {
    await withLooper(page);
    await openCard(page, 'loop');
    const socket = (port: string) => page.locator(`[data-node-id="loop"][data-port-id="${port}"]`);
    for (const port of ['press', 'length', 'wet', 'dry']) await expect(socket(port)).toHaveCount(1);
    for (const port of ['record', 'stop', 'undo', 'mute1', 'state']) await expect(socket(port)).toHaveCount(0);
});
