import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { askEngine, settleField } from './journeys/coreSupport';

/** Light that goes along with the song: a show brings its lamps, and both cards show what the lamps do now. */

const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const colours = (page: Page, id: string) => card(page, id).locator('.lamp-row__lamp').evaluateAll((lamps) => lamps.map((lamp) => (lamp as HTMLElement).style.color));

test('a light show brings its lamps, moves by itself, and a press gives it another look', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('stage lights');
    await page.screenshot({ path: test.info().outputPath('asked.png') });
    await page.keyboard.press('Enter');
    await expect(card(page, 'show')).toBeVisible();
    await expect(card(page, 'out2')).toBeVisible();
    await settleField(page);

    await expect.poll(() => colours(page, 'show')).toHaveLength(4);
    const first = await colours(page, 'show');
    await expect.poll(() => colours(page, 'show')).not.toEqual(first);
    await page.screenshot({ path: test.info().outputPath('breathe.png') });

    // Still: every second lamp has the same colour, and it stays.
    await card(page, 'show').getByRole('button', { name: 'show: Still' }).click();
    await expect.poll(async () => {
        const [a, b, c, d] = await colours(page, 'show');
        return a === c && b === d && a !== b;
    }).toBe(true);
    await expect.poll(async () => String(await colours(page, 'out2')) === String(await colours(page, 'show'))).toBe(true);

    // What stands goes dark on the lamps alone where they are turned down.
    await askEngine(page, 'set out2.level 0');
    await expect.poll(() => colours(page, 'out2')).toEqual(Array(4).fill('rgb(0, 0, 0)'));
    expect((await colours(page, 'show'))[0]).not.toBe('rgb(0, 0, 0)');
});

test('one press on a look while the song plays gives that part of the song its light', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const edit = 'track riff -> synth\nnotes riff 1 x4 C3 E3 G3 E3\nnode show light.show look=0 change=0';
    await page.evaluate((lines) => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<unknown> } }).__openjammerE2E.agentTool('edit', { lines }), edit);
    await expect(card(page, 'show')).toBeVisible();
    await settleField(page);
    const look = (name: string) => card(page, 'show').getByRole('button', { name: `show: ${name}` });
    await askEngine(page, 'transport play');
    const beat = async () => Number(/position=([\d.]+)/.exec((await askEngine(page, 'transport')).join('\n'))![1]);
    await expect.poll(beat).toBeGreaterThan(4.1);
    await look('Chase').click();
    await page.getByRole('button', { name: 'Put this movement in the song' }).click();
    await expect.poll(async () => (await askEngine(page, 'song')).join('\n')).toContain('show.look');
    await page.screenshot({ path: test.info().outputPath('kept.png') });

    // Later in the song another one: it stays too, with no word more.
    await expect.poll(beat).toBeGreaterThan(8.1);
    await look('Wave').click();
    await page.waitForTimeout(700);
    await expect(look('Wave')).toHaveAttribute('aria-pressed', 'true');

    // From the start each part has its own.
    await askEngine(page, 'transport stop');
    await askEngine(page, 'transport seek 0');
    await askEngine(page, 'transport play');
    await expect(look('Still')).toHaveAttribute('aria-pressed', 'true');
    await expect(look('Chase')).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
    await expect(look('Wave')).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
});
