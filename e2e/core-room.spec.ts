import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { askEngine, settleField, showArrangement } from './journeys/coreSupport';

/**
 * A song opened with a real mouse on its ruler, while the page's own engine
 * plays it: room comes in, time goes, and the music goes on in its place.
 */

interface Clip { startTick: number; lengthTick: number }
type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; snapshot(): { tracks: { clips: Clip[] }[] } } };

const BAR = 3840;
const bars = (page: Page) => page.evaluate((bar) => (window as unknown as Bridge).__openjammerE2E.snapshot().tracks.map(({ clips }) => clips.map(({ startTick, lengthTick }) => [startTick / bar, lengthTick / bar]).sort((a, b) => a[0]! - b[0]!)), BAR);
const seam = (page: Page) => page.locator('.arrangement-seam:not(.is-gone)');
/** Where the engine is, in bars. */
const place = async (page: Page) => Number(/position=([\d.]+)/.exec((await askEngine(page, 'transport')).join('\n'))![1]) / 4;

test('held still, the song opens under the hand and what plays goes on', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    const notes = (track: string) => [1, 2, 3, 4].map((bar) => `notes ${track} ${bar} C3 E3 G3 E3`).join('\n');
    const lines = ['node bass audio.voice\nnode out2 audio.out\nwire bass.audio -> out2.audio', `track riff -> synth\n${notes('riff')}`, `track low -> bass\n${notes('low')}`, 'tempo 60'];
    for (const said of lines) expect(await page.evaluate((text) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: text }).then(({ ok }) => ok), said)).toBe(true);
    await showArrangement(page);
    await settleField(page);
    expect(await bars(page)).toEqual([[[0, 4]], [[0, 4]]]);

    const ruler = (await page.locator('.arrangement-bars-row').boundingBox())!;
    const field = (await page.locator('.arrangement-ruler-viewport').boundingBox())!;
    const wide = (await page.locator('.arrangement-clip').first().boundingBox())!.width / 4;
    const at = (bar: number): [number, number] => [field.x + bar * wide + 1, ruler.y + ruler.height - 6];
    const hold = async (bar: number) => {
        await page.mouse.move(...at(bar));
        await page.mouse.down();
        await expect(seam(page)).toBeVisible();
    };

    // It plays in the third bar, and two bars come in before it.
    await page.mouse.click(...at(2));
    await page.keyboard.press('Space');
    await expect.poll(() => place(page)).toBeGreaterThan(2);
    await hold(1);
    await page.mouse.move(...at(2), { steps: 4 });
    await page.mouse.move(...at(3), { steps: 4 });
    await expect(seam(page)).toHaveText('+2 bars');
    expect(await place(page)).toBeLessThan(4);
    await page.mouse.up();
    expect(await bars(page)).toEqual([[[0, 1], [3, 3]], [[0, 1], [3, 3]]]);
    await expect.poll(() => place(page)).toBeGreaterThan(4);
    await expect(page.locator('.arrangement-seam')).toHaveCount(0);

    await page.keyboard.press('ControlOrMeta+z');
    expect(await bars(page)).toEqual([[[0, 4]], [[0, 4]]]);
    await expect.poll(() => place(page)).toBeLessThan(4);
    await page.keyboard.press('Space');

    // Folded: the second bar goes under what comes behind it. Escape has it back.
    for (const kept of [false, true]) {
        await hold(2);
        await page.mouse.move(...at(1), { steps: 4 });
        await expect(seam(page)).toHaveText('−1 bar');
        if (!kept) await page.keyboard.press('Escape');
        await page.mouse.up();
        expect(await bars(page)).toEqual(kept ? [[[0, 1], [1, 2]], [[0, 1], [1, 2]]] : [[[0, 4]], [[0, 4]]]);
    }

    // The keys do it at once, without a question.
    await page.mouse.click(...at(1));
    await page.keyboard.press('ControlOrMeta+e');
    expect(await bars(page)).toEqual([[[0, 1], [2, 2]], [[0, 1], [2, 2]]]);
});
