import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { loudness, showArrangement } from './journeys/coreSupport';

/**
 * Play a beat and press L: it goes on by itself, at the tempo it was played.
 * The strokes are given inside the page, so that a busy computer does not
 * shift them against each other.
 */

interface Song { tempoBpm: number; locations?: { kind: string; startTick: number; endTick: number }[]; tracks: { clips: { startTick: number; lengthTick: number; sourceId: string }[] }[]; sources: Record<string, { notes: { tick: number; pitch: number }[] }> }
type Bridge = { __openjammerE2E: { snapshot(): Song | null } };

const BAR = 3840;
const song = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot());
const loop = (page: Page) => page.getByRole('button', { name: 'Loop', exact: true });

/** Strike `keys` so many milliseconds after now, the last with Shift. */
const strike = (page: Page, keys: readonly (readonly [ms: number, key: string])[]) => page.evaluate(async (strokes) => {
    const zero = performance.now();
    for (const [ms, key] of strokes) {
        while (performance.now() - zero < ms) await new Promise((next) => { setTimeout(next, Math.max(0, ms - (performance.now() - zero) - 1)); });
        const how = { key, code: `Key${key.toUpperCase()}`, shiftKey: key === 'L', bubbles: true, cancelable: true };
        const to = document.activeElement ?? document.body;
        to.dispatchEvent(new KeyboardEvent('keydown', how));
        to.dispatchEvent(new KeyboardEvent('keyup', how));
    }
}, keys);

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await showArrangement(page);
    await keyboardOn(page);
    await expect(loop(page), 'nothing goes round yet').toHaveCount(0);
});

test('the first beat sets the tempo, and goes round from L on without a gap', async ({ page }) => {
    // Two bars at 96: a bar is 2.5 s.
    await strike(page, [[0, 'z'], [625, 'c'], [1250, 'z'], [1875, 'c'], [2500, 'z'], [3125, 'c'], [3750, 'b'], [4375, 'c'], [5000, 'L']]);
    const pressed = Date.now();
    await expect.poll(async () => (await song(page))?.tempoBpm).toBe(96);
    const { locations, tracks, sources } = (await song(page))!;
    expect(locations).toMatchObject([{ kind: 'loop', startTick: 0, endTick: 2 * BAR }]);
    const clips = tracks.flatMap((track) => track.clips);
    expect(clips).toHaveLength(1);
    const at = sources[clips[0]!.sourceId]!.notes.map(({ tick }) => tick / (BAR / 4));
    expect(at).toHaveLength(8);
    at.forEach((beat, i) => { expect(Math.abs(beat - i), `stroke ${i + 1} lies on its beat`).toBeLessThan(0.1); });
    await expect(loop(page)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => loudness(page), 'it is heard with no hand on the keys').toBeGreaterThan(0.01);
    // It comes round: the readout is back in the first bar in the third one.
    await expect.poll(async () => (Date.now() - pressed > 5200 ? page.locator('.oj-transport__position').first().textContent() : ''), { timeout: 9000 }).toMatch(/^1\./);

    await page.keyboard.press('Space');
    await page.keyboard.press('ControlOrMeta+z');
    expect((await song(page))?.tracks.flatMap((track) => track.clips) ?? [], 'one step back').toEqual([]);
});

test('the loop beside Play is there once something was played, and does the same', async ({ page }) => {
    await strike(page, [[0, 'z'], [500, 'c'], [1000, 'z'], [1500, 'c']]);
    await loop(page).click();
    await expect.poll(async () => (await song(page))?.tracks.flatMap((track) => track.clips).length).toBe(1);
    await expect(loop(page)).toHaveAttribute('aria-pressed', 'true');
    expect((await song(page))!.locations).toMatchObject([{ kind: 'loop', startTick: 0 }]);
});

test('with the canvas alone L closes the loop too, and once more lays what was played over it', async ({ page }) => {
    await page.keyboard.press('Tab');
    await strike(page, [[0, 'z'], [500, 'c'], [1000, 'z'], [1500, 'c'], [2000, 'L']]);
    await expect(loop(page)).toHaveAttribute('aria-pressed', 'true');
    await strike(page, [[700, 'q'], [1200, 'e'], [1700, 'L']]);
    await expect.poll(async () => Object.values((await song(page))?.sources ?? {}).flatMap(({ notes }) => notes).length).toBe(6);
    await expect(loop(page), 'the beat goes on').toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Shift+L');
    await expect(loop(page), 'nothing new was played').toHaveAttribute('aria-pressed', 'false');
});
