/**
 * `engine-real.spec.ts` on the new core, in a page: the engine in the page's
 * AudioWorklet answers the transport, with no probe standing in for it, and
 * a decaying tail on the first-run rig is healthy sound, not a fault.
 */

import { expect, test } from '@playwright/test';
import {
    askEngine,
    bootCoreFirstRun,
    completeOnboarding,
    focusArrangement,
    isRolling,
    loudness,
    needsPageCore,
    openCorePaperSketch,
    playButton,
    playheadDisplay,
    showCanvas,
} from './journeys/coreSupport';

needsPageCore();

// Chromium's switch, which Firefox ignores and WebKit refuses to launch with. Every
// test here still starts the page's sound by a real touch (`touchPage`, or the first
// run's own clicks), which is what Firefox and WebKit need.
test.use({
    launchOptions: [
        async ({ browserName, launchOptions }, use) => {
            await use(browserName === 'chromium' ? { ...launchOptions, args: [...(launchOptions.args ?? []), '--autoplay-policy=no-user-gesture-required'] } : launchOptions);
        },
        { scope: 'worker' },
    ],
});

/** The playhead once it stops changing: two agreeing samples in a row. */
async function settledPlayhead(page: import('@playwright/test').Page): Promise<string> {
    let last = await playheadDisplay(page);
    for (let attempt = 0; attempt < 40; attempt += 1) {
        await page.waitForTimeout(50);
        const now = await playheadDisplay(page);
        if (now === last) return now;
        last = now;
    }
    throw new Error(`the transport never came to rest (last read ${last})`);
}

test.describe('the engine in a page, with no probe standing in for it', () => {
    test('Play on the song rolls the transport and moves the playhead; Pause holds it; Return to start goes back', async ({ page }) => {
        test.setTimeout(120_000);
        await openCorePaperSketch(page);

        await expect(playButton(page)).toHaveAttribute('aria-label', 'Play');
        const parked = await playheadDisplay(page);

        await playButton(page).click();
        // The engine answers within the same window the old engine was given.
        await expect(playButton(page)).toHaveAttribute('aria-label', 'Pause', { timeout: 1500 });
        expect(await isRolling(page)).toBe(true);

        // The pill reads bar and beat: within two beats of the song's tempo it must move on.
        const first = await playheadDisplay(page);
        await expect.poll(() => playheadDisplay(page), { timeout: 3_000, message: 'the playhead did not advance' }).not.toBe(first);
        await expect(page.locator('body')).not.toContainText(/did not acknowledge/i);
        expect((await askEngine(page, 'transport')).join(' ')).toMatch(/\bplaying\b/);

        // Pause holds the playhead where it stands, and the next press would go back to where play started.
        await playButton(page).click();
        await expect(playButton(page)).toHaveAttribute('aria-label', 'Return to where playback started');
        const stoppedAt = await settledPlayhead(page);
        await page.waitForTimeout(600);
        expect(await playheadDisplay(page)).toBe(stoppedAt);
        expect(stoppedAt).not.toBe(parked);

        // The way back on the core is its own button.
        await page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Return to start' }).click();
        await expect.poll(() => playheadDisplay(page), { timeout: 5_000 }).toBe(parked);
    });

    test('a second press on the stopped pill returns to where playback started', async ({ page }) => {
        await openCorePaperSketch(page);
        const parked = await playheadDisplay(page);
        await playButton(page).click();
        await expect.poll(() => isRolling(page)).toBe(true);
        await page.waitForTimeout(800);
        await playButton(page).click();
        await expect.poll(() => isRolling(page)).toBe(false);
        await playButton(page).click();
        await expect.poll(() => playheadDisplay(page), { timeout: 5_000 }).toBe(parked);
        expect(await isRolling(page)).toBe(false);
    });

    test('a transport command that changes nothing is still acknowledged', async ({ page }) => {
        test.setTimeout(120_000);
        await openCorePaperSketch(page);
        await focusArrangement(page);

        await expect(playButton(page)).toHaveAttribute('aria-label', 'Play');
        expect(await playheadDisplay(page)).toBe('1.1');

        await page.keyboard.press('Home');
        await page.waitForTimeout(300);
        await page.keyboard.press('Home');
        await page.waitForTimeout(2_000);

        await expect(page.locator('body')).not.toContainText(/did not acknowledge/i);
        await expect(page.locator('body')).not.toContainText(/last confirmed position/i);
        expect(await playheadDisplay(page)).toBe('1.1');
        expect(await isRolling(page)).toBe(false);
    });

    test('one key on the starter rig does not fault the engine for 40 seconds', async ({ page }) => {
        test.setTimeout(150_000);
        // The real first run, answering "Jam some keys".
        await bootCoreFirstRun(page);
        await completeOnboarding(page, { goal: 'Jam some keys' });
        const report = page.getByRole('dialog', { name: /^Imported .* rig$/ });
        if (await report.count()) await report.getByRole('button', { name: 'Done' }).click();
        await showCanvas(page);

        // The rig's keys: chosen on the canvas, then one key of the computer's.
        const keys = (await askEngine(page, 'patch')).map((line) => /^is node (\S+) keys\.in\b/.exec(line)?.[1]).find(Boolean);
        expect(keys, 'the jam rig plays from a keys.in').toBeTruthy();
        await page.locator(`[data-canvas-node-root="${keys}"]`).click({ position: { x: 40, y: 10 } });
        await page.keyboard.down('KeyZ');
        await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.001);
        await page.waitForTimeout(200);
        await page.keyboard.up('KeyZ');

        await page.waitForTimeout(40_000);

        await expect(page.getByTestId('web-engine-pill'), 'the engine is still there').toHaveCount(0);
        await expect(page.locator('.node-plugin-error-pill'), 'a decaying tail is healthy audio and must not badge any node').toHaveCount(0);
        await expect(page.locator('body')).not.toContainText(/sending noise we can't play/i);
        await expect(page.locator('body')).not.toContainText(/Sound degraded/i);
    });
});
