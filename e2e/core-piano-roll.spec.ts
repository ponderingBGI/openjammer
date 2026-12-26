import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { endPlaying, goInsideClip, insideClip, loudness, settleField, showArrangement } from './journeys/coreSupport';

/**
 * Making a part by hand inside a clip, with a real mouse and real keys on the
 * page's own engine: notes, chords, strums and hits, and the song plays them.
 */

interface Note { tick: number; durTick: number; pitch: number }
type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; snapshot(): { key?: string; tracks: { clips: { sourceId: string }[] }[]; sources: Record<string, { notes: Note[] }> } } };

const clip = (page: Page) => page.locator('.arrangement-clip[data-clip-id]');
const notes = (page: Page) => page.evaluate(() => {
    const { tracks, sources } = (window as unknown as Bridge).__openjammerE2E.snapshot();
    return sources[tracks[0]!.clips[0]!.sourceId]!.notes.map(({ tick, durTick, pitch }) => ({ tick, durTick, pitch })).sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
});

async function open(page: Page, lines: string): Promise<void> {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate((text) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: text }).then(({ ok }) => ok), lines)).toBe(true);
    await showArrangement(page);
    await expect(clip(page)).toHaveCount(1);
    await settleField(page);
    await goInsideClip(page, clip(page));
}

test('a press draws a note, C makes it a chord, a pull strums it, and the song plays it', async ({ page }) => {
    // The third bar is empty but for its last note, so what is heard there was put there.
    await open(page, 'track riff -> synth\nnotes riff 1 C3:1 Eb3:1 G3:2 Ab2:2 G2:2\nnotes riff 4 C3:1');
    await expect(page.locator('.piano-roll__key')).toHaveText('C minor');
    const field = (await insideClip(page).locator('.piano-roll__field').boundingBox())!;
    const first = (await page.locator('.piano-roll-note[data-note-id]').first().boundingBox())!;
    const [bar, row] = [first.width * 4, first.height + 1];
    // On C, right at the third bar.
    await page.mouse.click(field.x + 2 * bar + 6, first.y + first.height / 2);
    await expect.poll(async () => (await notes(page)).filter((note) => note.tick === 7680)).toMatchObject([{ tick: 7680, pitch: 48 }]);
    // Twice as long by its end, then a chord of three on it.
    await page.keyboard.press('.');
    await page.keyboard.press('c');
    const chord = async () => (await notes(page)).filter((note) => note.tick >= 7680 && note.tick < 11_520);
    await expect.poll(async () => (await chord()).map((note) => note.pitch)).toEqual([48, 51, 55]);
    const grip = (await page.locator('[data-grip="stretch"]').boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(field.x + 3 * bar + 5, grip.y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await chord()).map((note) => note.tick + note.durTick)).toEqual([11_520, 11_520, 11_520]);
    const strum = (await page.locator('[data-grip="strum"]').boundingBox())!;
    await page.mouse.move(strum.x + strum.width / 2, strum.y + strum.height / 2);
    await page.mouse.down();
    await page.mouse.move(strum.x + strum.width / 2 + bar / 16, strum.y + row, { steps: 6 });
    await page.mouse.up();
    const strummed = await chord();
    expect(strummed.map((note) => note.pitch)).toEqual([48, 51, 55]);
    expect(strummed[0]!.tick).toBeLessThan(strummed[1]!.tick);
    expect(strummed[1]!.tick).toBeLessThan(strummed[2]!.tick);
    // Undone step by step, and there again.
    for (let step = 0; step < 5; step++) await page.keyboard.press('ControlOrMeta+z');
    expect(await chord()).toEqual([]);
    for (let step = 0; step < 5; step++) await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await chord()).toEqual(strummed);
    await page.locator('.oj-transport__play').click();
    await page.waitForTimeout(4_600);
    await expect.poll(() => loudness(page), { intervals: [50], timeout: 1_500 }).toBeGreaterThan(0.005);
});

test('the key a hand sets stays with the song', async ({ page }) => {
    await open(page, 'track riff -> synth\nnotes riff 1 C3:1 Eb3:1 G3:2');
    await page.locator('.piano-roll__key').click();
    await page.getByRole('radio', { name: 'dorian' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.piano-roll__key')).toHaveText('C dorian');
    // The engine's own song has it, so the project does.
    const song = () => page.evaluate(() => (window as unknown as Partial<Bridge>).__openjammerE2E?.snapshot()?.key);
    expect(await song()).toBe('C dorian');
    await page.waitForTimeout(500);
    await page.reload();
    await expect.poll(song, { timeout: 30_000 }).toBe('C dorian');
});

test('what is played with a clip open is seen in it, and Play plays it', async ({ page }) => {
    await open(page, 'track riff -> synth\nnotes riff 4 C5:1');
    await keyboardOn(page);
    for (const key of ['z', 'c', 'b']) {
        await page.keyboard.down(key);
        await page.waitForTimeout(150);
        await page.keyboard.up(key);
    }
    const field = (await insideClip(page).locator('.piano-roll__field').boundingBox())!;
    const played = page.getByTestId('ink').locator('i');
    await expect(played).toHaveCount(3);
    // It was an octave and more below what the roll showed.
    for (const { y, height } of await played.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON() as DOMRect))) {
        expect(y).toBeGreaterThanOrEqual(field.y);
        expect(y + height).toBeLessThanOrEqual(field.y + field.height);
    }
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    await endPlaying(page);
    await page.keyboard.press('Space');
    await expect.poll(async () => (await notes(page)).map((note) => note.pitch)).toEqual([48, 72, 52, 55]);
    await expect.poll(() => loudness(page), { intervals: [50] }).toBeGreaterThan(0.01);
});
