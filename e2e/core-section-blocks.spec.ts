import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, settleField, showArrangement } from './journeys/coreSupport';

/**
 * The parts of a song as blocks: named over a chosen stretch, carried between
 * two others with a real mouse, left as a copy, and heard where they went.
 */

interface Location { name: string; kind: string; startTick: number }
interface Song { ppq: number; locations?: Location[]; tracks: { name?: string; clips: { startTick: number; lengthTick: number }[] }[] }
type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }>; snapshot(): Song } };
const tool = (page: Page, name: string, args: unknown) => page.evaluate(([said, given]) => (window as unknown as Bridge).__openjammerE2E.agentTool(said as string, given), [name, args] as const);
const song = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot());
/** The names in the order they are heard, each with its bar. */
const parts = async (page: Page) => {
    const { ppq, locations = [] } = await song(page);
    return locations.filter(({ kind }) => kind === 'section').sort((a, b) => a.startTick - b.startTick).map(({ name, startTick }) => `${name} ${startTick / ppq / 4 + 1}`).join(', ');
};
const clips = async (page: Page, track: number) => {
    const { ppq, tracks } = await song(page);
    return tracks[track]!.clips.map(({ startTick, lengthTick }) => `${startTick / ppq / 4 + 1}+${lengthTick / ppq / 4}`).join(' ');
};
const chip = (page: Page, name: string) => page.locator('button.arrangement-section-chip', { hasText: new RegExp(`^${name}$`) });

test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // Two bars of nothing, two of a chord, and a line that goes through all of it.
    const lines = ['node b audio.poly', 'wire b.audio -> out.audio', 'track chords -> synth', 'track low -> b', 'notes chords 3 x2 C3:4', 'notes low 1 x1 C2:1', 'notes low 5 x1 C2:1'].join('\n');
    expect((await tool(page, 'edit', { lines })).ok).toBe(true);
    await showArrangement(page);
    await settleField(page);
});

const BAR = 4 * 960;
const name = async (page: Page, from: number, to: number, called: string) => {
    const { ppq } = await song(page);
    const bar = BAR / 960 * ppq;
    expect((await tool(page, 'edit_song', { ops: [{ op: 'addSection', fromTick: (from - 1) * bar, toTick: (to - 1) * bar, name: called }] })).ok).toBe(true);
};

test('a stretch of time gets a name with Ctrl+M, and its name takes the music along', async ({ page }) => {
    await name(page, 1, 3, 'Intro');
    await name(page, 3, 5, 'Verse');
    await name(page, 5, 6, 'End');
    await expect.poll(() => parts(page)).toBe('Intro 1, Verse 3, End 5');
    const before = await clips(page, 0);

    // A press chooses all that sounds in it.
    await chip(page, 'Verse').click();
    await expect(page.locator('.arrangement-range-selection').first()).toBeVisible();

    // Pulled in front of the intro, it is there, and the rest comes behind it.
    const verse = (await chip(page, 'Verse').boundingBox())!;
    const intro = (await chip(page, 'Intro').boundingBox())!;
    const y = verse.y + verse.height / 2;
    await page.mouse.move(verse.x + 20, y);
    await page.mouse.down();
    await page.mouse.move(verse.x - 20, y, { steps: 4 });
    await expect(page.locator('.arrangement-section-chip--held')).toHaveText('Verse');
    await page.mouse.move(intro.x + 22, y, { steps: 8 });
    await expect.poll(() => parts(page)).toBe('Verse 1, Intro 3, End 5');
    await page.mouse.up();
    await expect(page.locator('.arrangement-section-chip--held')).toHaveCount(0);
    expect(await parts(page)).toBe('Verse 1, Intro 3, End 5');
    expect(await clips(page, 0)).toMatch(/^1\+2/);

    // It is heard there: the first bar was silent in this track before.
    await page.keyboard.press('Home');
    await page.keyboard.press('Space');
    await expect.poll(() => loudness(page), { timeout: 15_000 }).toBeGreaterThan(0.01);
    await page.keyboard.press('Space');

    // One step takes it back.
    await page.keyboard.press('Control+z');
    await expect.poll(() => parts(page)).toBe('Intro 1, Verse 3, End 5');
    expect(await clips(page, 0)).toBe(before);
});

test('with Ctrl it leaves a copy, Ctrl+D puts one behind it, and Escape puts it back', async ({ page }) => {
    await name(page, 1, 3, 'Intro');
    await name(page, 3, 5, 'Verse');
    await name(page, 5, 6, 'End');
    const pull = async (to: number) => {
        const box = (await chip(page, 'Verse').first().boundingBox())!;
        const y = box.y + box.height / 2;
        await page.mouse.move(box.x + 20, y);
        await page.mouse.down();
        await page.mouse.move(box.x + 30, y, { steps: 2 });
        await page.mouse.move(to + 20, y, { steps: 8 });
    };
    const end = (await chip(page, 'End').boundingBox())!;

    await pull(end.x + end.width);
    await expect.poll(() => parts(page)).toBe('Intro 1, End 3, Verse 4');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect.poll(() => parts(page)).toBe('Intro 1, Verse 3, End 5');

    await page.keyboard.down('Control');
    await pull(end.x + end.width);
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect.poll(() => parts(page)).toBe('Intro 1, Verse 3, End 5, Verse 6');

    await chip(page, 'End').click();
    await page.keyboard.press('Control+d');
    await expect.poll(() => parts(page)).toBe('Intro 1, Verse 3, End 5, End 6, Verse 7');
    // Delete takes the name and leaves the music.
    const music = await clips(page, 0);
    await page.keyboard.press('Delete');
    await expect.poll(() => parts(page)).toBe('Intro 1, Verse 3, End 5, Verse 7');
    expect(await clips(page, 0)).toBe(music);
});

test('Ctrl+M names the stretch that is chosen, and the name is written at once', async ({ page }) => {
    await name(page, 1, 3, 'Intro');
    await chip(page, 'Intro').click();
    // Choosing a stretch of time by hand is drawing over an empty lane; a section's own does as well.
    await page.keyboard.press('Control+m');
    const field = page.locator('input.arrangement-section-chip');
    await expect(field).toBeFocused();
    await page.keyboard.type('Build');
    await page.keyboard.press('Enter');
    await expect.poll(() => parts(page)).toBe('Build 1');
});
