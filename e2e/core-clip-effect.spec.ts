import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, settleField, showArrangement } from './journeys/coreSupport';

/** An effect on one clip alone: chosen with a real mouse, added from the field, and heard on the page's own engine only where that clip is. */

interface Clip { id: string; startTick: number; through?: string[] }
type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; snapshot(): { tracks: { clips: Clip[] }[] }; graphSnapshot(): { nodes: { id: string }[] } } };

const edit = (page: Page, lines: string) => page.evaluate((said) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: said }).then(({ ok }) => ok), lines);
const clips = (page: Page) => page.locator('.arrangement-clip[data-clip-id]');
/** The effects of each clip, from left to right. */
const through = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot().tracks.flatMap((track) => track.clips).sort((a, b) => a.startTick - b.startTick).map((clip) => clip.through?.join(' ') ?? ''));
const has = (page: Page, id: string) => page.evaluate((node) => (window as unknown as Bridge).__openjammerE2E.graphSnapshot().nodes.some((card) => card.id === node), id);

test('an effect added with a clip chosen is heard on that clip alone, and goes with its cross', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // Four seconds of one held chord, and the same again.
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x2 C3+G3:4')).toBe(true);
    await showArrangement(page);
    await expect(clips(page)).toHaveCount(1);
    await settleField(page);
    await clips(page).click({ position: { x: 40, y: 12 } });
    await page.keyboard.press('ControlOrMeta+d');
    await expect(clips(page)).toHaveCount(2);

    await clips(page).first().click({ position: { x: 40, y: 12 } });
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('filter');
    await page.keyboard.press('Enter');
    await expect.poll(() => through(page)).toEqual(['filter', '']);
    const tag = clips(page).first().locator('..').locator('.arrangement-clip-effect');
    await expect(page.locator('.arrangement-clip-effect')).toHaveCount(1);
    await expect(tag.locator('.arrangement-clip-effect__name')).toHaveAccessibleName('Filter');
    // The card and the clip came as one step, and go as one.
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => through(page)).toEqual(['', '']);
    await expect.poll(() => has(page, 'filter')).toBe(false);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => through(page)).toEqual(['filter', '']);

    // One that lets next to nothing through: silent for the first clip, and the second is as it was.
    expect(await edit(page, 'set filter.cutoff 20')).toBe(true);
    await page.locator('.oj-transport__play').click();
    await page.waitForTimeout(1_000);
    const dark = await loudness(page);
    await expect.poll(() => loudness(page), { timeout: 8_000 }).toBeGreaterThan(Math.max(0.005, dark * 5));
    await page.keyboard.press('Space');

    await tag.hover();
    await tag.getByRole('button', { name: 'Take Filter off this clip' }).click();
    await expect(page.locator('.arrangement-clip-effect')).toHaveCount(0);
    await expect.poll(() => has(page, 'filter')).toBe(false);
});

test('a clip pulled to another track takes its effect along, and undo puts both back', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node second audio.poly\nwire second.audio -> out.audio\ntrack riff -> synth\nnotes riff 1 x2 C3+G3:4\ntrack low -> second\nnotes low 9 x2 C2:4')).toBe(true);
    await showArrangement(page);
    await expect(clips(page)).toHaveCount(2);
    await settleField(page);
    await clips(page).first().click({ position: { x: 40, y: 12 } });
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('filter');
    await page.keyboard.press('Enter');
    await expect.poll(() => through(page)).toEqual(['filter', '']);
    await expect.poll(() => has(page, 'filter')).toBe(true);
    expect(await edit(page, 'set filter.cutoff 321')).toBe(true);

    const [clip, other] = [(await clips(page).first().boundingBox())!, (await clips(page).nth(1).boundingBox())!];
    // Below its line: above it the hand marks a stretch of time.
    await page.mouse.move(clip.x + 100, clip.y + 44);
    await page.mouse.down();
    await page.mouse.move(clip.x + 100, other.y + 44, { steps: 8 });
    await page.mouse.up();
    const cutoff = (id: string) => page.evaluate((node) => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }>; wires: Map<string, string> } } } }).__ojCore.session.patch.nodes.get(node)?.sets.get('cutoff'), id);
    await expect.poll(() => through(page)).toEqual([expect.stringMatching(/^filter_on_/), '']);
    const [there] = await through(page);
    await expect.poll(() => cutoff(there!)).toBe('321');
    await expect.poll(() => has(page, 'filter')).toBe(false);
    await expect(page.locator('.arrangement-clip-effect__name')).toHaveAccessibleName('Filter');

    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => through(page)).toEqual(['filter', '']);
    await expect.poll(() => cutoff('filter')).toBe('321');
    await expect.poll(() => has(page, there!)).toBe(false);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => through(page)).toEqual([there, '']);
    await expect.poll(() => cutoff(there!)).toBe('321');
    await expect.poll(() => has(page, 'filter')).toBe(false);

    // Cut, it is gone with its clip, and comes along to where that is pasted.
    await clips(page).first().click({ position: { x: 100, y: 44 } });
    await page.keyboard.press('ControlOrMeta+x');
    await expect.poll(() => through(page)).toEqual(['']);
    await expect.poll(() => has(page, there!)).toBe(false);
    await page.locator('.arrangement-track__name', { hasText: 'Riff' }).click();
    await page.keyboard.press('ControlOrMeta+v');
    await expect.poll(async () => (await through(page)).filter(Boolean)).toEqual([expect.stringMatching(/^filter_on_/)]);
    const back = (await through(page)).find(Boolean)!;
    expect(back).not.toBe(there);
    await expect.poll(() => cutoff(back)).toBe('321');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => has(page, back)).toBe(false);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => through(page)).toEqual([there, '']);
    await expect.poll(() => cutoff(there!)).toBe('321');

    // A deleted track comes back with it.
    await page.locator('.arrangement-track__name', { hasText: 'Low' }).click();
    await page.keyboard.press('Delete');
    await expect(page.locator('.arrangement-track__name', { hasText: 'Low' })).toHaveCount(0);
    await expect.poll(() => has(page, there!)).toBe(false);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => through(page)).toEqual([there, '']);
    await expect.poll(() => cutoff(there!)).toBe('321');
    const heard = () => page.evaluate((node) => (window as unknown as { __ojCore: { session: { patch: { wires: Map<string, string> } } } }).__ojCore.session.patch.wires.get(`${node}.audio`), there);
    await expect.poll(heard).toBe('low-gain.audio');
    // And so soon that the engine has not answered yet.
    await page.locator('.arrangement-track__name', { hasText: 'Low' }).click();
    await page.keyboard.press('Delete');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => cutoff(there!)).toBe('321');
    await expect.poll(heard).toBe('low-gain.audio');
});
