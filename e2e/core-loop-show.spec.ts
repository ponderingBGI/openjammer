import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { askEngine, settleField, showArrangement } from './journeys/coreSupport';

/**
 * A loop played like a show, with a real mouse on the page's own engine: what
 * was done to it round by round hangs in a roll at its end, comes out into the
 * song while it plays, and what plays goes on in the same place of the music.
 */

interface Clip { startTick: number; lengthTick: number; round?: number }
type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; snapshot(): { tracks: { clips: Clip[] }[]; locations?: { kind: string; startTick: number; endTick?: number }[] } } };

const BAR = 3840;
const roll = (page: Page) => page.locator('.arrangement-loop-roll');
const bars = (page: Page, track: number) => page.evaluate(([at, bar]) => (window as unknown as Bridge).__openjammerE2E.snapshot().tracks[at!]!.clips.map(({ startTick, lengthTick }) => [startTick / bar!, lengthTick / bar!]).sort((a, b) => a[0]! - b[0]!), [track, BAR]);
const loopEnd = (page: Page) => page.evaluate((bar) => (window as unknown as Bridge).__openjammerE2E.snapshot().locations!.find(({ kind }) => kind === 'loop')!.endTick! / bar, BAR);
/** Where the engine is, in bars. */
const place = async (page: Page) => Number(/position=([\d.]+)/.exec((await askEngine(page, 'transport')).join('\n'))![1]) / 4;

test('rounds of a loop come out into the song as they were heard, and the music goes on', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    const lines = ['node bass audio.voice\nnode out2 audio.out\nwire bass.audio -> out2.audio', 'track riff -> synth\nnotes riff 1 C3 E3 G3 E3', 'track low -> bass\nnotes low 1 C2:2 G1:2', 'tempo 200'];
    for (const said of lines) expect(await page.evaluate((text) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: text }).then(({ ok }) => ok), said)).toBe(true);
    await showArrangement(page);
    await settleField(page);
    await page.keyboard.press('l');
    await expect.poll(() => loopEnd(page)).toBe(1);
    await page.keyboard.press('Space');
    // Only to listen to it is no show.
    await page.waitForTimeout(2600);
    await expect(roll(page)).toHaveCount(0);
    await page.getByText('Low', { exact: true }).last().hover();
    await page.getByRole('button', { name: 'Mute Low' }).click();
    await expect(roll(page)).toHaveAccessibleName(/^Unroll [3-9] rounds/, { timeout: 8000 });

    // Two rounds of it, by hand: the last of them is where it is now.
    const box = (await roll(page).boundingBox())!;
    const wide = box.x + box.width / 2 - (await page.locator('.arrangement-ruler-content').first().boundingBox())!.x;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + wide, box.y + box.height / 2, { steps: 6 });
    await expect(roll(page)).toHaveText('×2');
    await page.mouse.up();
    expect(await loopEnd(page)).toBe(2);
    expect(await bars(page, 0)).toEqual([[0, 2]]);
    await expect.poll(() => place(page)).toBeGreaterThan(1);

    // Taken back, it goes round in the one bar again.
    await page.keyboard.press('ControlOrMeta+z');
    expect(await loopEnd(page)).toBe(1);
    expect(await bars(page, 0)).toEqual([[0, 1]]);
    await expect.poll(() => place(page)).toBeLessThan(1);
    await page.waitForTimeout(1500);
    expect(await place(page)).toBeLessThan(1);

    // A press lets all of it off, and all of it is in sight.
    await roll(page).click();
    await expect.poll(() => loopEnd(page)).toBeGreaterThan(2);
    const end = await loopEnd(page);
    expect(await bars(page, 0)).toEqual([[0, end]]);
    // The muted one is there from the start until the hand came, and never again.
    const low = await bars(page, 1) as [number, number][];
    expect(low[0]![0]).toBe(0);
    low.slice(1).forEach(([from], i) => expect(from).toBe(low[i]![0] + low[i]![1]));
    const [last, long] = low.at(-1)!;
    expect(last + long).toBeLessThanOrEqual(end - 1);
    await expect(roll(page)).toHaveCount(0);
});

test('"loop this" loops what was just played by hand, at the tempo it was played', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await keyboardOn(page);
    // Eight strokes, 600 milliseconds from one to the next: 100 beats a minute.
    const zero = Date.now();
    for (let i = 0; i < 8; i++) {
        await page.waitForTimeout(Math.max(0, zero + i * 600 - Date.now()));
        await page.keyboard.press(i % 2 ? 'c' : 'z', { delay: 60 });
    }
    // Long after the beat is over, in words.
    await page.waitForTimeout(1500);
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('loop this');
    await page.keyboard.press('Enter');
    // The first song brings the transport with it: until then there is none to ask.
    await expect(async () => expect((await askEngine(page, 'transport')).join()).toMatch(/playing/)).toPass({ timeout: 10_000 });
    expect(await loopEnd(page)).toBe(2);
    const bpm = Number(/bpm=([\d.]+)/.exec((await askEngine(page, 'transport')).join('\n'))![1]);
    expect(Math.abs(bpm - 100), `${bpm}`).toBeLessThan(4);
});
