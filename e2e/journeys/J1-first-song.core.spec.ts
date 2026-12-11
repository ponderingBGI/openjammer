import { expect, test } from '@playwright/test';
import { assertAudiblePeak, assertMusicalDuration, assertSectionsDiffer, decodeWav, energyFingerprint } from '../helpers/audio';
import { exportSong, needsPageCore, openCoreStarter, pointerDrag } from './coreSupport';

/**
 * J1 on the new core, in a page: start a song, play it on the engine in the
 * page, mix it, export it and hear the file. The transport is the engine's
 * own: nothing stands in for it, so Play really rolls.
 */
needsPageCore();

test('@journey J1 First Song on the core — start, play, mix, export, and hear the result', async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openCoreStarter(page, 'First Light');

    const transport = page.getByRole('group', { name: 'Transport' });
    const position = page.locator('.oj-transport__position');
    const parked = await position.getAttribute('aria-label');
    await transport.getByRole('button', { name: 'Play', exact: true }).click();
    // The engine's transport rolls: the pill says Pause, and the playhead moves.
    await expect(transport.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await expect.poll(() => position.getAttribute('aria-label'), { timeout: 10_000 }).not.toBe(parked);
    await transport.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(transport.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Mix', exact: true }).click();
    const fader = page.getByRole('region', { name: /mixer/i }).getByRole('slider', { name: /gain/i }).first();
    const gainBefore = await fader.inputValue();
    await pointerDrag(page, fader, 0, -36);
    await expect.poll(() => fader.inputValue()).not.toBe(gainBefore);
    await page.getByRole('button', { name: 'Mix', exact: true }).click();

    const wav = decodeWav(await exportSong(page));
    // 24 bars at 84 BPM, then the core's automatic tail (`oj-render`): it ends
    // once the sound past the song has gone quiet, so it is shorter than the
    // old engine's fixed four-beat tail, never longer.
    const song = (24 * 4 * 60) / 84;
    expect(wav.durationSeconds).toBeGreaterThanOrEqual(song);
    assertMusicalDuration(wav, song + (4 * 60) / 84 / 2, (4 * 60) / 84 / 2 + 0.2);
    assertAudiblePeak(wav, -48, 0.1);
    const fingerprint = energyFingerprint(wav, 16);
    const sections = Array.from({ length: 4 }, (_, index) => fingerprint.slice(index * 4, index * 4 + 4));
    assertSectionsDiffer(sections, 0.005);
    expect(wav.bitsPerSample).toBe(24);
    expect(wav.channels).toBe(2);
    expect(errors).toEqual([]);
});
