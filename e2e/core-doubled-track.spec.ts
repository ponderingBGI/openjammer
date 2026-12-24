import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, settleField, showArrangement } from './journeys/coreSupport';

/** A track doubled in the app: two channels, so what is done to the one is not heard on the other. */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; graphSnapshot(): { nodes: { id: string }[]; connections: { sourceNodeId: string; targetNodeId: string }[] } } };

const edit = (page: Page, lines: string) => page.evaluate((said) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: said }).then(({ ok }) => ok), lines);
const cables = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.graphSnapshot().connections.map((wire) => `${wire.sourceNodeId} > ${wire.targetNodeId}`).filter((cable) => cable.includes('filter')).sort());

test('a doubled track has an effect and a fader of its own', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x4 C3+G3:4')).toBe(true);
    await page.locator('[data-canvas-node-root="synth"]').click({ position: { x: 20, y: 12 } });
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('filter');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await cables(page)).length).toBe(2);
    const before = await cables(page);
    await showArrangement(page);
    await settleField(page);
    const heads = page.locator('.arrangement-track');
    await expect(heads).toHaveCount(1);
    await heads.first().locator('.arrangement-track__name').click();
    await page.keyboard.press('ControlOrMeta+d');
    await expect(heads).toHaveCount(2);
    await expect.poll(() => cables(page)).toHaveLength(before.length * 2);

    // The first one silent, the second plays on; its own effect closed, nothing is left.
    await page.locator('.oj-transport__play').click();
    await expect.poll(() => loudness(page), { timeout: 8_000 }).toBeGreaterThan(0.01);
    await heads.first().hover();
    await heads.first().getByRole('button', { name: /^Mute/ }).click();
    await page.waitForTimeout(700);
    const alone = await loudness(page);
    expect(alone).toBeGreaterThan(0.005);
    await page.keyboard.press('Space');

    for (let steps = 0; steps < 2; steps++) await page.keyboard.press('ControlOrMeta+z');
    await expect(heads).toHaveCount(1);
    await expect.poll(() => cables(page)).toEqual(before);
    // And with one step forward it is there again, effect and all.
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(heads).toHaveCount(2);
    await expect.poll(() => cables(page)).toHaveLength(before.length * 2);
});
