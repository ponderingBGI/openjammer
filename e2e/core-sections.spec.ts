import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { askEngine, settleField, showArrangement } from './journeys/coreSupport';

/**
 * A song played live by its parts, typed as they would be said: the engine of
 * the page goes to the part on the line, plays nothing in between, and goes
 * round the part somebody stays in.
 */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; summary?: string }> } };

const edit = (page: Page, lines: string) => page.evaluate((text) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: text }), lines);
const transport = async (page: Page) => (await askEngine(page, 'transport')).join('\n');
/** Where the engine is, in bars from 0. */
const place = async (page: Page) => Number(/position=([\d.]+)/.exec(await transport(page))![1]) / 4;
const say = async (page: Page, words: string) => {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
};

test('a song goes from part to part in time, and round the part somebody stays in', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    const made = await edit(page, 'track riff -> synth\nnotes riff 1 x8 C3 E3 G3 E3\ntempo 120\nsection 1 2 Verse\nsection 3 4 Bridge\nsection 5 6 Chorus\nsection 7 8 End');
    expect(made).toMatchObject({ ok: true });
    await showArrangement(page);
    await settleField(page);

    await page.keyboard.press('Space');
    await expect.poll(() => place(page)).toBeGreaterThan(0.1);
    await say(page, 'go to chorus');
    // The Verse is played to its end, and the Chorus comes in place of the Bridge.
    await expect.poll(() => transport(page)).toContain('goes=16@8');
    const seen: number[] = [];
    await expect.poll(async () => { seen.push(await place(page)); return seen.at(-1)!; }, { timeout: 8000, intervals: [50] }).toBeGreaterThan(4);
    expect(seen.filter((at) => at > 2.1 && at < 4)).toEqual([]);
    expect(seen.some((at) => at > 1.5 && at <= 2.1)).toBe(true);

    await say(page, 'stay here');
    await expect.poll(() => transport(page)).toMatch(/loop=16\S*24/);
    // A press on a name goes there too, at the end of the round, and one more calls it off.
    const end = page.getByRole('button', { name: 'End', exact: true });
    await end.click();
    await expect.poll(() => transport(page)).toContain('goes=24@24');
    await expect(end.locator('.arrangement-comes-next')).toHaveCount(1);
    // Quicker, it would be a double click, which is for another name.
    await page.waitForTimeout(600);
    await end.click();
    await expect.poll(() => transport(page)).not.toContain('goes');
    await expect(end.locator('.arrangement-comes-next')).toHaveCount(0);
    // Round it goes; and with the next part the loop comes along, now at the next bar line.
    await say(page, 'go to verse now');
    await expect.poll(() => place(page), { timeout: 5000 }).toBeLessThan(2);
    await expect.poll(() => transport(page)).toMatch(/loop=0\S*8/);
    await say(page, 'go on');
    await expect.poll(() => place(page), { timeout: 8000 }).toBeGreaterThan(2.1);
});

test('the assistant sends the song on by name', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x12 C3 E3 G3 E3\nsection 1 8 Verse\nsection 9 12 Chorus\nplay')).toMatchObject({ ok: true });
    await expect.poll(() => place(page)).toBeGreaterThan(0);
    expect(JSON.stringify(await edit(page, 'go solo'))).toContain('there are Verse, Chorus');
    expect(JSON.stringify(await edit(page, 'go chorus now'))).toMatch(/goes there at bar [1-3]\./);
    await expect.poll(() => place(page), { timeout: 5000 }).toBeGreaterThan(8);
});
