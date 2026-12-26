import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { askEngine, settleField, showArrangement } from './journeys/coreSupport';

/** Tracks that come in and go out on the next bar line, as somebody plays a song live: a held M, and by name. */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; summary?: string }> } };

const edit = (page: Page, lines: string) => page.evaluate((text) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: text }), lines);
const place = async (page: Page) => Number(/position=([\d.]+)/.exec((await askEngine(page, 'transport')).join('\n'))![1]);
/** What waits in the engine: a frame later than it is seen. */
const waits = async (page: Page) => (await askEngine(page, 'cue')).join('\n');

test('a track waits for the bar line and shows it, and pressed again it stays as it is', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node top audio.synth\nwire top.audio -> out.audio\ntrack riff -> synth\nnotes riff 1 x16 C3 E3 G3 E3\ntrack high -> top\nnotes high 1 x16 C5 G5\nset high.mute 1\ntempo 100')).toMatchObject({ ok: true });
    await showArrangement(page);
    await settleField(page);
    const mute = page.getByRole('button', { name: 'Mute high' });
    const waiting = page.locator('.arrangement-comes-in');
    await expect(mute).toHaveAttribute('aria-pressed', 'true');

    await page.keyboard.press('Space');
    // Early in a bar, so that there is time to look.
    await expect.poll(async () => (await place(page)) % 4, { intervals: [30] }).toBeLessThan(0.5);
    await mute.click({ delay: 400 });
    await expect(waiting).toHaveCount(1);
    await expect.poll(() => waits(page)).toMatch(/^cue \d+ (un)?set \S+\.mute/m);
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    if (process.env.OJ_PICTURE) await page.waitForTimeout(900);
    if (process.env.OJ_PICTURE) await page.screenshot({ path: process.env.OJ_PICTURE });
    // It comes by itself, on the line.
    await expect(mute).toHaveAttribute('aria-pressed', 'false', { timeout: 4000 });
    expect((await place(page)) % 4).toBeLessThan(1);
    await expect(waiting).toHaveCount(0);
    await expect.poll(() => waits(page)).not.toMatch(/^cue \d/m);

    // By its name it goes again; and a press before the line calls that off.
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('drop high');
    await page.keyboard.press('Enter');
    await expect(waiting).toHaveCount(1);
    await mute.click();
    await expect(waiting).toHaveCount(0);
    await expect.poll(() => waits(page)).not.toMatch(/^cue \d/m);
    await expect(mute).toHaveAttribute('aria-pressed', 'false');

    // A short press is as quick as ever.
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'true', { timeout: 300 });
});

test('the assistant brings tracks in together, and says at which bar', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node top audio.synth\nwire top.audio -> out.audio\ntrack riff -> synth\nnotes riff 1 x16 C3 E3 G3 E3\ntrack high -> top\nnotes high 1 x16 C5 G5\nset high.mute 1\ntempo 100\nplay')).toMatchObject({ ok: true });
    await expect.poll(() => place(page)).toBeGreaterThan(0);
    expect(JSON.stringify(await edit(page, 'bring high\ndrop riff'))).toMatch(/comes at bar \d+\./);
    await expect.poll(async () => (await askEngine(page, 'song')).join('\n'), { timeout: 5000 }).toMatch(/riff track[^\n]* mute=1/);
    expect((await askEngine(page, 'song')).join('\n')).not.toMatch(/high track[^\n]* mute=1/);
});

test('a part that goes round is written anew while it sounds, and comes on the bar', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x4 C3 E3 G3 E3\nloop 1 4\ntempo 140\nplay')).toMatchObject({ ok: true });
    await showArrangement(page);
    await expect.poll(() => place(page)).toBeGreaterThan(0);
    const keys = async () => new Set([...(await askEngine(page, 'song')).join('\n').matchAll(/ note [^\n]*key=(\d+)/g)].map(([, key]) => Number(key)));

    expect(JSON.stringify(await edit(page, 'at 3\nclear riff 1 4\nnotes riff 1 x4 A3 C4 E4 C4\nat 4\ndrop riff'))).toMatch(/comes at bar 3\..*comes at bar 4\./);
    await expect(page.locator('.arrangement-comes-in')).toHaveCount(1);
    await expect.poll(() => waits(page)).toMatch(/^cue 8 .*\ncue 12 /m);
    expect(await keys()).toEqual(new Set([48, 52, 55]));

    await expect.poll(keys, { timeout: 8000, intervals: [30] }).toEqual(new Set([57, 60, 64]));
    expect(await place(page)).toBeGreaterThanOrEqual(8);
    await expect(page.getByRole('button', { name: 'Mute riff' })).toHaveAttribute('aria-pressed', 'true', { timeout: 5000 });
    await expect(page.locator('.arrangement-comes-in')).toHaveCount(0);
});
