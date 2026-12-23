import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { goInsideClip, loudness, settleField, showArrangement } from './journeys/coreSupport';

/**
 * A clip that repeats, with a real mouse on the page's own engine: it comes off
 * the roll at its end, and whatever is changed in one round is changed in all.
 */

interface Clip { id: string; startTick: number; lengthTick: number; round?: number; into?: number; sourceId: string }
type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; snapshot(): { tracks: { clips: Clip[] }[]; sources: Record<string, { notes: { tick: number; pitch: number }[] }> } } };

const BAR = 3840;
const clip = (page: Page) => page.locator('.arrangement-clip[data-clip-id]');
const roll = (page: Page) => page.locator('.arrangement-clip-roll');
const notes = (page: Page) => page.locator('.piano-roll-note[data-note-id]');
const clips = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot().tracks.flatMap((track) => track.clips));
const written = (page: Page) => page.evaluate(() => {
    const { tracks, sources } = (window as unknown as Bridge).__openjammerE2E.snapshot();
    return sources[tracks[0]!.clips[0]!.sourceId]!.notes.map(({ tick, pitch }) => `${pitch}@${tick}`).sort();
});

/** Take the roll by its middle and go this far. */
async function pull(page: Page, dx: number) {
    const box = (await roll(page).boundingBox())!;
    const [x, y] = [box.x + 9, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 8 });
    await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // A bar of two notes; the last beat is silent.
    expect(await page.evaluate((lines) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines }).then(({ ok }) => ok), 'track riff -> synth\nnotes riff 1 C3:1 G3:1')).toBe(true);
    await showArrangement(page);
    await expect(clip(page)).toHaveCount(1);
    await settleField(page);
    await clip(page).hover();
    await expect(roll(page)).toHaveCSS('opacity', '1');
});

test('pulled off its roll a clip repeats in whole rounds, in one step of undo, and rolled up again it is as it was', async ({ page }) => {
    const [before] = await clips(page);
    const { width } = (await clip(page).boundingBox())!;
    // A little beside the third seam: it holds there.
    await pull(page, width * 2 + 6);
    expect(await clips(page)).toEqual([{ ...before, lengthTick: 3 * BAR, round: BAR }]);
    await expect(clip(page).locator('.clip-seams__line')).toHaveCount(1);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await clips(page)).toEqual([before]);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await clip(page).hover();
    await pull(page, -width * 4);
    expect(await clips(page)).toEqual([before]);
});

test('a press lets one more round off, and the arrows do the same', async ({ page }) => {
    await roll(page).click({ position: { x: 9, y: 20 } });
    await expect.poll(async () => (await clips(page))[0]).toMatchObject({ lengthTick: 2 * BAR, round: BAR });
    await roll(page).focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await clips(page))[0]!.lengthTick).toBe(3 * BAR);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await clips(page))[0]!.round).toBeUndefined();
});

test('a later round is heard, and one note in it is the note in every round', async ({ page }) => {
    const { width } = (await clip(page).boundingBox())!;
    await pull(page, width * 3);
    await goInsideClip(page, clip(page));
    await expect(notes(page)).toHaveCount(8);
    // Take the first note of the third round up a key: it goes up in all four.
    const third = notes(page).and(page.locator('[data-heard$="@7680"]')).first();
    const box = (await third.boundingBox())!;
    const row = box.height + 1;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - row * 2, { steps: 5 });
    await page.mouse.up();
    expect(await written(page)).toEqual(['50@0', '55@960']);
    await expect(page.locator('.piano-roll-note.is-selected')).toHaveCount(4);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    // The second bar and on is only there because the clip repeats.
    await page.locator('.oj-transport__play').click();
    await page.waitForTimeout(2_300);
    await expect.poll(() => loudness(page), { intervals: [50], timeout: 3_000 }).toBeGreaterThan(0.005);
});

test('what is played over a loop joins its round', async ({ page }) => {
    await keyboardOn(page);
    const { width } = (await clip(page).boundingBox())!;
    await pull(page, width * 3);
    // The hand is still on the roll, and the keys are the song's.
    await page.keyboard.press('Space');
    // The keyboard is switched on, and the letters are notes.
    await page.keyboard.press('2');
    await page.waitForTimeout(2_500);
    await page.keyboard.down('b');
    await page.waitForTimeout(200);
    await page.keyboard.up('b');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await written(page)).length).toBe(3);
    const [only, ...more] = await clips(page);
    expect(more).toEqual([]);
    expect(only).toMatchObject({ lengthTick: 4 * BAR, round: BAR });
    const { tick } = await page.evaluate(() => {
        const { tracks, sources } = (window as unknown as Bridge).__openjammerE2E.snapshot();
        return sources[tracks[0]!.clips[0]!.sourceId]!.notes.at(-1)!;
    });
    expect(tick).toBeLessThan(BAR);
});

test('a long clip keeps its picture however far one goes in', async ({ page }) => {
    await page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: 'notes riff 2 x127 C3:1 G3:1' }));
    const long = clip(page).last();
    await expect(clip(page)).toHaveCount(2);
    const { x, y } = (await long.boundingBox())!;
    await page.mouse.move(x + 20, y + 20);
    await page.keyboard.down('Control');
    for (let i = 0; i < 24; i++) await page.mouse.wheel(0, -200);
    await page.keyboard.up('Control');
    // Wider than any canvas a browser draws.
    await expect.poll(async () => (await long.boundingBox())!.width).toBeGreaterThan(70_000);
    const seen = () => long.locator('.arrangement-clip__canvas').evaluate((canvas: HTMLCanvasElement) => {
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
        return data.some((value, i) => i % 4 === 3 && value > 0);
    });
    await expect.poll(seen).toBe(true);
});
