import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { openCard } from './helpers/openCard';
import { clipCount, isRolling, loudness, showArrangement, showCanvas } from './journeys/coreSupport';

/**
 * A looper as it is played (`src/components/Nodes/drawn/LoopTape.tsx`): one
 * button that records round after round, a row for each layer, one button that
 * plays and stops, and Ctrl+Z for what went wrong. With a real mouse, on the
 * page's own engine, looping a tone that sounds by itself.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page) => page.locator('[data-canvas-node-root="loop"]');
const tape = (page: Page) => card(page).locator('.loop-tape');
const state = (page: Page, now: string) => expect(tape(page)).toHaveAttribute('data-looper-state', now, { timeout: 15_000 });
const edit = (page: Page, ...lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), lines);

async function withLooper(page: Page, dials = ''): Promise<void> {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node tone audio.sine freq=220', `node loop audio.looper dry=0 ${dials}`.trim(), 'wire tone.audio -> loop.audio', 'unwire out.audio', 'wire loop.audio -> out.audio', 'layout node loop place x=420 y=262')).toBe(true);
    await expect(card(page)).toBeVisible();
    await showCanvas(page);
    let last = NaN;
    await expect.poll(async () => { const { x } = (await card(page).boundingBox())!; const still = x === last; last = x; return still; }, { intervals: [150] }).toBe(true);
}

const layer = (page: Page, n: number) => page.locator(`[data-looper-layer="${n}"]`);

test('one button records round after round, and shows that it does, until it is pressed again', async ({ page }) => {
    await withLooper(page, 'length=1');
    const press = page.locator('[data-looper-press]');
    // The first press also wakes the page's sound.
    await press.click();
    await state(page, '2');
    await expect(tape(page)).toHaveClass(/is-recording/);
    await expect(press).toHaveAttribute('aria-pressed', 'true');
    // What comes in is drawn as it comes.
    await expect.poll(() => page.locator('.loop-tape__row.is-take path').getAttribute('d')).toMatch(/\d/);
    // The loop is a second long: it goes on with a layer, and another.
    await state(page, '4');
    await expect(layer(page, 2)).toBeVisible({ timeout: 15_000 });
    await expect(tape(page)).toHaveClass(/is-recording/);
    await press.click();
    await state(page, '3');
    await expect(tape(page)).not.toHaveClass(/is-recording/);
    await expect(page.locator('.loop-tape__row.is-take')).toHaveCount(0);
});

test('a layer is silenced, taken away and brought back, and one button plays and stops', async ({ page }) => {
    await withLooper(page, 'length=0');
    const press = page.locator('[data-looper-press]');
    // With no length, the second press says how long the loop is.
    await press.click();
    await state(page, '2');
    await press.click();
    await state(page, '3');
    await expect(layer(page, 1)).toBeVisible();
    // The tone itself does not pass (dry is 0): what sounds is the loop.
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);

    await card(page).getByRole('button', { name: /Stop the loop/ }).click();
    await state(page, '5');
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    await card(page).getByRole('button', { name: /Play the loop/ }).click();
    await state(page, '3');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);

    const clear = card(page).getByRole('button', { name: 'loop: Clear' });
    await clear.click();
    await state(page, '0');
    await expect(layer(page, 1)).toHaveCount(0);
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    await page.keyboard.press('Control+z');
    await expect(layer(page, 1)).toBeVisible();
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
});

test('Ctrl+Z calls off a take that is being recorded', async ({ page }) => {
    await withLooper(page, 'length=30');
    await page.locator('[data-looper-press]').click();
    await state(page, '2');
    await page.keyboard.press('Control+z');
    await state(page, '0');
    await expect(card(page)).toBeVisible();
});

test('an open looper keeps its tape near its top: only the sound and the pedal have sockets', async ({ page }) => {
    await withLooper(page);
    await openCard(page, 'loop');
    const socket = (port: string) => page.locator(`[data-node-id="loop"][data-port-id="${port}"]`);
    for (const port of ['press', 'length', 'wet', 'dry']) await expect(socket(port)).toHaveCount(1);
    for (const port of ['record', 'stop', 'undo', 'mute1', 'state']) await expect(socket(port)).toHaveCount(0);
});

test('what is played into the looper is heard from it alone: Play does not take it into the song too', async ({ page }) => {
    await withLooper(page);
    expect(await edit(page, 'unwire loop.audio', 'wire synth.audio -> loop.audio')).toBe(true);
    await keyboardOn(page);
    const press = page.locator('[data-looper-press]');
    const strike = async () => { await page.keyboard.down('z'); await page.waitForTimeout(150); await page.keyboard.up('z'); };
    await press.click();
    await state(page, '2');
    await strike();
    await press.click();
    await state(page, '3');
    await showArrangement(page);
    const ink = page.getByTestId('ink');
    await expect(ink).toBeVisible();
    await expect(ink).toHaveClass(/is-looped/);
    await page.keyboard.press('Space');
    await expect.poll(() => isRolling(page)).toBe(true);
    await expect(ink).toBeVisible();
    expect(await clipCount(page)).toBe(0);
    await page.keyboard.press('Space');
    await expect.poll(() => isRolling(page)).toBe(false);
    // Wanted in the song all the same, it is a press away.
    await page.keyboard.press('Enter');
    await expect.poll(() => clipCount(page)).toBe(1);
    await expect(ink).toHaveCount(0);
});
