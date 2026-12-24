import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { goInsideClip, needsPageCore, settleField, showArrangement } from './journeys/coreSupport';

/** A bend drawn under the notes is heard, and is seen at the note. */

needsPageCore();

/** The strongest tone that is heard now, in Hz; 0 in silence. */
const pitch = (page: Page) => page.evaluate(() => {
    const web = (window as unknown as { __ojWebCore: { context: AudioContext; node: AudioWorkletNode; tones?: AnalyserNode } }).__ojWebCore;
    if (!web.tones) {
        web.tones = web.context.createAnalyser();
        web.tones.fftSize = 8192;
        web.tones.smoothingTimeConstant = 0;
        web.node.connect(web.tones);
    }
    const loud = new Float32Array(web.tones.frequencyBinCount);
    web.tones.getFloatFrequencyData(loud);
    const most = loud.reduce((best, level, bin) => (level > loud[best]! ? bin : best), 0);
    return loud[most]! > -60 ? most * web.context.sampleRate / web.tones.fftSize : 0;
});

test('a bend drawn under a note is heard, and one undo takes it back', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // The A below the middle C for two bars.
    await page.evaluate(() => (window as unknown as { __openjammerE2E: { agentTool(name: string, input: unknown): Promise<unknown> } }).__openjammerE2E
        .agentTool('edit', { lines: 'track riff -> synth\nnotes riff 1 A3:4\nnotes riff 2 A3:4' }));
    await showArrangement(page);
    await settleField(page);
    await goInsideClip(page, page.locator('.arrangement-clip[data-clip-id]'));
    await page.getByRole('button', { name: 'How hard' }).click();

    const strip = page.locator('.piano-roll__strip');
    const box = (await strip.boundingBox())!;
    const bent = page.locator('.piano-roll__bent path');
    await expect(bent).toHaveCount(0);
    // Up by two semitones for the whole second bar.
    await page.mouse.move(box.x + box.width * 0.5 + 2, box.y + 4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + 4, { steps: 8 });
    await page.mouse.up();
    await expect(bent).toHaveCount(1);

    const seen: number[] = [];
    await page.keyboard.press('Home');
    await page.keyboard.press('Space');
    await expect.poll(async () => { seen.push(await pitch(page)); return seen.some((hz) => hz > 240 && hz < 254); }, { intervals: [50], timeout: 10_000 }).toBe(true);
    expect(seen.some((hz) => hz > 210 && hz < 230)).toBe(true);
    await page.keyboard.press('Space');

    await page.keyboard.press('Control+z');
    await expect(bent).toHaveCount(0);
    await page.keyboard.press('Control+Shift+z');
    await expect(bent).toHaveCount(1);
});

test('a bent note that is pulled to another place is bent there', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // Two bars: a note in the first, and nothing in the second but its last beat.
    await page.evaluate(() => (window as unknown as { __openjammerE2E: { agentTool(name: string, input: unknown): Promise<unknown> } }).__openjammerE2E
        .agentTool('edit', { lines: 'track riff -> synth\nnotes riff 1 A3:2 -:2\nnotes riff 2 -:3 A3:1' }));
    await showArrangement(page);
    await settleField(page);
    await goInsideClip(page, page.locator('.arrangement-clip[data-clip-id]'));
    await page.getByRole('button', { name: 'How hard' }).click();
    const box = (await page.locator('.piano-roll__strip').boundingBox())!;
    await page.mouse.move(box.x + box.width / 16, box.y + 4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 5, box.y + 4, { steps: 8 });
    await page.mouse.up();

    const line = () => page.locator('.piano-roll__bent path').first().boundingBox();
    const before = (await line())!;
    const note = (await page.locator('.piano-roll [data-note-id]').first().boundingBox())!;
    await page.mouse.move(note.x + note.width / 2, note.y + note.height / 2);
    await page.mouse.down();
    await page.mouse.move(note.x + note.width / 2 + box.width / 2, note.y + note.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect(page.locator('.piano-roll__bent path')).toHaveCount(1);
    const now = (await line())!;
    expect(now.x - before.x).toBeCloseTo(box.width / 2, -1);
    expect(now.height).toBeCloseTo(before.height, 0);

    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await line())!.x).toBeCloseTo(before.x, 0);
});
