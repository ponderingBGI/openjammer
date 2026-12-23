import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, needsPageCore } from './journeys/coreSupport';

/** `audio.tuner` on the page's own engine: the string that is heard, and how far off it is. */

needsPageCore();

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }>; patch: { wires: Map<string, string> } } } };
const edit = (page: Page, ...lines: string[]) => page.evaluate((all) => (window as unknown as Core).__ojCore.session.edit(all).then(({ ok }) => ok), lines);

async function addTuner(page: Page): Promise<void> {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('guitar tuner');
    await expect(page.getByRole('option').first()).toContainText('tuner', { ignoreCase: true });
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-canvas-node-root="tuner"]')).toBeVisible();
}

/** Ten seconds of a string that rings on, with its overtones. */
function string(hz: number): Buffer {
    const rate = 48_000;
    const wav = Buffer.alloc(44 + rate * 20);
    wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
    for (let i = 0; i < rate * 10; i++) wav.writeInt16LE(Math.round([1, 2, 3, 4].reduce((sum, n) => sum + (5000 / n) * Math.sin((2 * Math.PI * hz * n * i) / rate), 0)), 44 + i * 2);
    return wav;
}

/** What Chromium's test microphone plays: the A string of a guitar, 20 cents flat. */
const file = join(mkdtempSync(join(tmpdir(), 'oj-tuner-')), 'string.wav');
writeFileSync(file, string(108.75));
test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium has a test microphone');
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${file}`] } });

test('a tuner added by name listens to the microphone, and says the note and which way to turn', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await addTuner(page);
    const card = page.locator('[data-canvas-node-root="tuner"]');
    await expect(card).toBeVisible();
    await expect(page.locator('[data-canvas-node-root="in"]')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as Core).__ojCore.session.patch.wires.get('tuner.audio'))).toBe('in.audio');

    // The low E of a guitar, 20 cents under; then in tune.
    const dial = card.getByRole('meter');
    await expect(dial).toHaveAttribute('aria-valuetext', 'nothing heard');
    expect(await edit(page, 'node string audio.saw freq=81.46', 'layout node string place x=40 y=420', 'unwire tuner.audio', 'wire string.audio -> tuner.audio')).toBe(true);
    await page.mouse.click(640, 340);
    await expect(dial).toHaveAttribute('aria-valuetext', 'E2, 20 cents flat');
    await page.waitForTimeout(300);
    await page.screenshot({ path: test.info().outputPath('flat.png') });
    expect(await edit(page, 'set string.freq 82.407')).toBe(true);
    await expect(dial).toHaveAttribute('aria-valuetext', 'E2, in tune');
    // To be read from afar.
    await card.click({ position: { x: 40, y: 12 } });
    await page.keyboard.press('e');
    await page.waitForTimeout(800);
    await page.screenshot({ path: test.info().outputPath('in-tune.png') });
});

test('a pluck on the microphone opens it, and the A string is flat', async ({ page }) => {
    // This browser's microphone was shut last time: it opens with a pluck, not by itself.
    await page.addInitScript(() => localStorage.setItem('openjammer-input', 'off'));
    await bootCore(page, { project: 'example' });
    await addTuner(page);
    await page.locator('[data-canvas-node-root="in"]').getByRole('button', { name: /^Listen with/ }).click();
    await expect(page.locator('[data-canvas-node-root="tuner"]').getByRole('meter')).toHaveAttribute('aria-valuetext', 'A2, 20 cents flat', { timeout: 15_000 });
    await page.screenshot({ path: test.info().outputPath('string.png') });
});
