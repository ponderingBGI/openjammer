import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { askEngine, settleField, showArrangement } from './journeys/coreSupport';

/**
 * A song that changes its tempo: said, heard from the engine of the page at the
 * tempo it has there, pulled by hand on the ruler, and one tempo again.
 */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; summary?: string }> } };

const edit = (page: Page, lines: string) => page.evaluate((text) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: text }), lines);
const said = async (page: Page, what: RegExp) => Number(what.exec((await askEngine(page, 'transport')).join('\n'))![1]);
const bpm = (page: Page) => said(page, / bpm=([\d.]+)/);
const beat = (page: Page) => said(page, /position=([\d.]+)/);
const say = async (page: Page, words: string) => {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
};
const points = (page: Page) => page.locator('.arrangement-tempo__point').evaluateAll((all) => all.map((point) => point.getAttribute('aria-label')));

test('a song slows down at its end, as it is said, played and pulled', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x8 C3 E3 G3 E3\ntempo 240')).toMatchObject({ ok: true });
    await showArrangement(page);
    await settleField(page);
    await expect(page.locator('.arrangement-tempo')).toHaveCount(0);

    await say(page, 'slow down at the end');
    await expect.poll(() => points(page)).toEqual(['Tempo 240 at bar 1', 'Tempo 240 at bar 7', 'Tempo 168 at bar 9']);
    await page.locator('.arrangement-ruler-viewport').hover();
    await page.screenshot({ path: test.info().outputPath('slows.png') });

    // Heard: the engine is at the tempo of each place it comes by, and never jumps in the song.
    await say(page, 'bar 6');
    await page.keyboard.press('Space');
    const seen: { beat: number; bpm: number }[] = [];
    await expect.poll(async () => {
        seen.push({ beat: await beat(page), bpm: await bpm(page) });
        return seen.at(-1)!.beat;
    }, { timeout: 10_000, intervals: [40] }).toBeGreaterThan(31);
    expect(seen.every((at, i) => !i || at.beat >= seen[i - 1]!.beat)).toBe(true);
    expect(seen.filter((at) => at.beat < 23).every((at) => at.bpm === 240)).toBe(true);
    const along = seen.filter((at) => at.beat > 25 && at.beat < 31);
    expect(along.length).toBeGreaterThan(3);
    // Between the two answers it went on a little.
    for (const at of along) expect(Math.abs(at.bpm - (240 - (72 * (at.beat - 24)) / 8))).toBeLessThan(6);
    await page.keyboard.press('Space');

    // By hand: the last one down, and the engine has it.
    const last = (await page.locator('.arrangement-tempo__point').last().boundingBox())!;
    await page.mouse.move(last.x + 7, last.y + 7);
    await page.mouse.down();
    await page.mouse.move(last.x + 7, last.y + 47, { steps: 5 });
    await page.screenshot({ path: test.info().outputPath('pulled.png') });
    await page.mouse.up();
    await expect.poll(() => points(page)).toEqual(['Tempo 240 at bar 1', 'Tempo 240 at bar 7', 'Tempo 148 at bar 9']);
    await say(page, 'bar 9');
    await expect.poll(() => bpm(page)).toBe(148);

    // One tempo again, and an undo brings the changes back.
    await say(page, 'one tempo');
    await expect(page.locator('.arrangement-tempo')).toHaveCount(0);
    await expect.poll(() => bpm(page)).toBe(240);
    await say(page, 'undo');
    await expect.poll(() => bpm(page)).toBe(148);
});
