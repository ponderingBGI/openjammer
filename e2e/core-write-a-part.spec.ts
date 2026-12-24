import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, settleField, showArrangement } from './journeys/coreSupport';

/** A part written by hand for an instrument that nothing plays yet: from its empty lane to the beat that is heard. */

interface Clip { startTick: number; lengthTick: number; sourceId: string }
type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; snapshot(): { tracks?: { name?: string; clips: Clip[] }[]; sources?: Record<string, { notes?: { tick: number; pitch: number }[] }> } | null } };
const BAR = 3840;

/** The clips of the kit: how many bars, and what is hit when, in beats. */
const beat = (page: Page) => page.evaluate((bar) => {
    const song = (window as unknown as Bridge).__openjammerE2E.snapshot();
    return (song?.tracks ?? []).flatMap(({ clips }) => clips).map(({ lengthTick, sourceId }) => `${lengthTick / bar}: ${(song!.sources![sourceId]!.notes ?? []).map(({ tick, pitch }) => `${pitch}@${tick / 960}`).join(' ')}`);
}, BAR);

test('a beat for a kit no keyboard plays: double-click its lane, hit the squares, and the clip grows', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: 'node kit audio.drums\nwire kit.audio -> out.audio' }).then(({ ok }) => ok))).toBe(true);
    await showArrangement(page);
    // The synth the keys play, and the kit nothing plays.
    const lanes = page.locator('.arrangement-track');
    await expect(lanes).toHaveCount(2);
    await settleField(page);
    await lanes.last().locator('.arrangement-lane').dblclick({ position: { x: 20, y: 16 } });
    const roll = page.locator('.piano-roll:not([inert])');
    await expect(roll).toHaveClass(/is-drums/);
    await settleField(page);
    expect(await beat(page)).toEqual(['1: ']);

    // Its rows are its drums.
    const hit = async (atBeat: number, bars: number) => {
        const clip = (await roll.boundingBox())!;
        const kick = (await page.locator('.piano-key[data-key="36"]').boundingBox())!;
        await page.mouse.click(clip.x + clip.width * (atBeat + 0.05) / (bars * 4), kick.y + kick.height / 2);
    };
    await hit(0, 1);
    await hit(2, 1);
    await expect.poll(() => beat(page)).toEqual(['1: 36@0 36@2']);
    // Behind the end is room: the clip is two bars then, and all of it is in sight.
    const before = (await roll.boundingBox())!.width;
    await hit(4, 1);
    await expect.poll(() => beat(page)).toEqual(['2: 36@0 36@2 36@4']);
    await settleField(page);
    const after = (await roll.boundingBox())!;
    expect(after.x + after.width).toBeLessThanOrEqual(1280);
    expect(after.width).toBeLessThan(before * 1.5);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => beat(page)).toEqual(['1: 36@0 36@2']);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => beat(page)).toEqual(['2: 36@0 36@2 36@4']);

    await page.keyboard.press('Space');
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.005);
});
