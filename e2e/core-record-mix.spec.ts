import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { needsPageCore } from './journeys/coreSupport';

/** "Record my set": a recorder comes and takes all that is heard, also what joins while it records. */

needsPageCore();

const asked = (page: Page, line: string) =>
    page.evaluate((line) => (window as unknown as { __ojCore: { session: { request(line: string): Promise<{ lines: { head: string; rest: string }[] }> } } }).__ojCore.session.request(line).then((a) => a.lines.map((l) => `${l.head} ${l.rest}`)), line);
const edit = (page: Page, lines: string[]) =>
    page.evaluate((lines) => (window as unknown as { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }> } } }).__ojCore.session.edit(lines).then((a) => a.ok), lines);

async function say(page: Page, words: string): Promise<void> {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
}

/** The left side of a WAV of 32-bit floats. */
function leftOf(wav: Buffer): { sampleRate: number; sound: Float32Array } {
    const wide = 4 * wav.readUInt16LE(22);
    const from = wav.indexOf('data') + 8;
    return { sampleRate: wav.readUInt32LE(24), sound: Float32Array.from({ length: Math.floor((wav.length - from) / wide) }, (_, i) => wav.readFloatLE(from + i * wide)) };
}

/** How often a sound crosses zero upwards in a second. */
function pitch(samples: Float32Array, rate: number): number {
    let ups = 0;
    for (let i = 1; i < samples.length; i++) if (samples[i - 1]! < 0 && samples[i]! >= 0) ups++;
    return ups / (samples.length / rate);
}

test('all that is heard is recorded, also an instrument that comes while it records', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, ['node low audio.sine freq=200', 'node both audio.mix', 'unwire out.audio', 'wire synth.audio -> both.a', 'wire low.audio -> both.b', 'wire both.audio -> out.audio'])).toBe(true);
    await say(page, 'record my set');
    const recorder = page.locator('[data-canvas-node-root="recorder"]');
    await expect(recorder).toBeVisible();
    // No cable goes into it.
    expect((await asked(page, 'patch')).some((line) => line.includes('-> recorder.audio'))).toBe(false);
    await page.waitForTimeout(1200);
    // Another takes the place of the first at the speaker, by a cable of its own.
    expect(await edit(page, ['node high audio.sine freq=900', 'unwire out.audio', 'wire high.audio -> out.audio'])).toBe(true);
    await page.waitForTimeout(1200);
    await say(page, 'stop recording');

    // The take is a file of the person's own with one press.
    const saved = page.waitForEvent('download');
    await recorder.getByRole('button', { name: 'Save Take 1' }).click();
    const file = await saved;
    expect(file.suggestedFilename()).toMatch(/ take 1\.wav$/);
    const bytes = await readFile(await file.path());
    const { sampleRate, sound } = leftOf(bytes);
    const part = Math.round(sampleRate * 0.5);
    expect(sound.length).toBeGreaterThan(4 * part);
    expect(pitch(sound.subarray(part / 5, part), sampleRate)).toBeCloseTo(200, -1);
    expect(pitch(sound.subarray(-part), sampleRate)).toBeCloseTo(900, -1);
});

test('a take is heard by a press or by its name, and Space ends it', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await say(page, 'record my set');
    const recorder = page.locator('[data-canvas-node-root="recorder"]');
    await expect(recorder.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await page.waitForTimeout(6000);
    await say(page, 'stop recording');
    const ends = recorder.getByRole('button', { name: 'Stop Take 1' });
    await recorder.getByText('Take 1').click();
    await expect(ends).toBeVisible();
    await ends.click();
    const plays = recorder.getByRole('button', { name: 'Hear Take 1' });
    await expect(plays).toBeVisible();
    await say(page, 'play the recording');
    await expect(ends).toBeVisible();
    await page.locator('body').press('Space');
    await expect(plays).toBeVisible();
});
