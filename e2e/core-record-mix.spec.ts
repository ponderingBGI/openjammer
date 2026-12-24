import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { needsPageCore } from './journeys/coreSupport';

/** "Record my set": a recorder comes and takes all that is heard, also what joins while it records. */

needsPageCore();

const asked = (page: Page, line: string) =>
    page.evaluate((line) => (window as unknown as { __ojCore: { session: { request(line: string): Promise<{ lines: { head: string; rest: string }[] }> } } }).__ojCore.session.request(line).then((a) => a.lines.map((l) => `${l.head} ${l.rest}`)), line);
const edit = (page: Page, lines: string[]) =>
    page.evaluate((lines) => (window as unknown as { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }> } } }).__ojCore.session.edit(lines).then((a) => a.ok), lines);

/** The sounds that are kept here, by what names them. */
const sounds = async (page: Page) => (await asked(page, 'blobs')).flatMap((line) => /^stored ([0-9a-f]{64}) \d+ here/.exec(line)?.[1] ?? []);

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
    const before = await sounds(page);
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

    let hash = '';
    await expect.poll(async () => {
        hash = (await sounds(page)).find((one) => !before.includes(one)) ?? '';
        return hash;
    }).not.toBe('');
    // The engine hands out the bytes of what the patch names.
    expect(await edit(page, [`node take audio.sample sample=blob:${hash}:take.wav`])).toBe(true);
    await expect.poll(() => asked(page, 'missing')).toEqual([]);
    const bytes = Buffer.concat((await asked(page, `fetch ${hash}`)).filter((line) => line.startsWith('blob ')).map((line) => Buffer.from(line.split(' ')[4]!, 'base64')));
    const { sampleRate, sound } = leftOf(bytes);
    const part = Math.round(sampleRate * 0.5);
    expect(sound.length).toBeGreaterThan(4 * part);
    expect(pitch(sound.subarray(part / 5, part), sampleRate)).toBeCloseTo(200, -1);
    expect(pitch(sound.subarray(-part), sampleRate)).toBeCloseTo(900, -1);
});
