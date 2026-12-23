import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, settleField, showArrangement } from './journeys/coreSupport';

/**
 * How loud a clip is, on the line across it: pulled with a real mouse, and heard
 * on the page's own engine while the song plays.
 */

interface Clip { id: string; startTick: number; gain?: number }
type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; snapshot(): { tracks: { clips: Clip[] }[] } } };

const clip = (page: Page) => page.locator('.arrangement-clip[data-clip-id]');
const line = (page: Page) => clip(page).locator('.arrangement-clip__level');
const only = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot().tracks.flatMap((track) => track.clips)[0]!);

/** Take the clip's line a third in from its left and pull it this far. */
async function pull(page: Page, dx: number, dy: number) {
    const box = (await clip(page).boundingBox())!;
    const own = (await line(page).boundingBox())!;
    const [x, y] = [box.x + box.width / 3, own.y + own.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // Two bars of one held chord, so that it is as loud all the way.
    expect(await page.evaluate((lines) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines }).then(({ ok }) => ok), 'track riff -> synth\nnotes riff 1 x8 C3+G3:4')).toBe(true);
    await showArrangement(page);
    await expect(clip(page)).toHaveCount(1);
    await settleField(page);
});

test('the line across a clip of notes is how loud it is, heard while it plays, one step of undo', async ({ page }) => {
    const before = await only(page);
    await page.locator('.oj-transport__play').click();
    await page.waitForTimeout(800);
    const full = await loudness(page);
    expect(full).toBeGreaterThan(0.005);
    await pull(page, 0, 200);
    expect((await only(page)).gain).toBe(0);
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeLessThan(full / 50);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await only(page)).toEqual(before);
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(full / 2);
});

test('pulled sideways the line lets go and the clip moves', async ({ page }) => {
    const before = await only(page);
    await pull(page, 160, 2);
    const after = await only(page);
    expect(after.startTick).toBeGreaterThan(before.startTick);
    expect(after.gain).toBe(before.gain);
});

test('a double-click on the line brings a clip back to 0 dB', async ({ page }) => {
    await pull(page, 0, 12);
    const { gain } = await only(page);
    expect(gain).toBeLessThan(1);
    await line(page).dblclick({ position: { x: 60, y: 4 } });
    await expect.poll(async () => (await only(page)).gain ?? 1).toBe(1);
    // It stayed outside: the double-click was the line's.
    await expect(page.locator('.piano-roll-note')).toHaveCount(0);
});
