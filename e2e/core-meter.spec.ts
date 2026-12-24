import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { askEngine, settleField, showArrangement } from './journeys/coreSupport';

/** A song that changes its meter: said, drawn on the ruler, and counted that way by the engine of the page. */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; summary?: string }> } };

const edit = (page: Page, lines: string) => page.evaluate((text) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: text }), lines);
const place = async (page: Page) => {
    const [, bar, beat, meter] = / bar=(\d+) beat=(\d+).* meter=(\S+)/.exec((await askEngine(page, 'transport')).join('\n'))!;
    return `${bar}.${beat} ${meter}`;
};
const say = async (page: Page, words: string) => {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
};
const meters = (page: Page) => page.locator('.arrangement-meter').allTextContents();

test('a song has a bar of seven and a part in three, as it is said', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x8 C3 E3 G3 E3\ntempo 240')).toMatchObject({ ok: true });
    await showArrangement(page);
    await settleField(page);
    await expect(page.locator('.arrangement-meter')).toHaveCount(0);

    await say(page, 'in 3 from bar 5');
    await expect.poll(() => meters(page)).toEqual(['4/4', '3/4']);
    await say(page, 'bar 3');
    await say(page, 'one bar of 7/8');
    await expect.poll(() => meters(page)).toEqual(['4/4', '7/8', '4/4', '3/4']);
    await page.locator('.arrangement-ruler-viewport').hover();
    await page.screenshot({ path: test.info().outputPath('meters.png') });

    // The engine counts the same bars: beat 11.5 is the first of bar 4.
    await expect.poll(() => place(page)).toBe('3.1 7/8');
    await say(page, 'bar 4');
    await expect.poll(() => place(page)).toBe('4.1 4/4');
    await say(page, 'bar 6');
    await expect.poll(() => place(page)).toBe('6.1 3/4');

    // One meter again, and an undo brings them back.
    await say(page, '3/4 all through');
    await expect(page.locator('.arrangement-meter')).toHaveCount(0);
    await say(page, 'bar 2');
    await expect.poll(() => place(page)).toBe('2.1 3/4');
    await say(page, 'undo');
    await expect.poll(() => meters(page)).toEqual(['4/4', '7/8', '4/4', '3/4']);
});
