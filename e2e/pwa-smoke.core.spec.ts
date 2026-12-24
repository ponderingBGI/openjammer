import { test, expect } from '@playwright/test';
import { assertAudiblePeak, decodeWav } from './helpers/audio';
import { CORE_PAGE, listenForAudioWords, loudness, needsPageCore, noFilesWarnings, unpackingWarnings, openCoreStarter, pageCoreReady, touchPage } from './journeys/coreSupport';
import { keyboardOn } from './helpers/keyboardOn';

/**
 * `pwa-smoke.spec.ts` on the new core, in a page: the production bundle
 * loads cross-origin isolated, mounts, starts the engine in the page's
 * AudioWorklet on a touch and is heard, with no console error, and exports
 * a song as a WAV file.
 */
needsPageCore();

// Allowlists: what browsers say that the app does not control.
const WARN_ALLOWLIST: RegExp[] = [
    /cross-origin isolated/i,
    /AudioContext was (not allowed|prevented)/i,
    /was prevented from loading/i,
    /Tracking Prevention/i,
    /Synchronous XMLHttpRequest/i,
];
const ERROR_ALLOWLIST: RegExp[] = [/Web MIDI API/i];

test.describe('PWA shell on the core', () => {
    test('loads cross-origin isolated, mounts the app and starts the engine in the page', async ({ page }) => {
        const pageErrors: string[] = [];
        page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
        await page.goto(CORE_PAGE);
        await expect(page.locator('#root')).toBeAttached();
        expect(await page.evaluate(() => self.crossOriginIsolated), 'crossOriginIsolated must be true (COOP/COEP served)').toBe(true);
        const hasSab = await page.evaluate(() => {
            try {
                void new SharedArrayBuffer(8);
                return true;
            } catch {
                return false;
            }
        });
        expect(hasSab, 'SharedArrayBuffer must be constructible under isolation').toBe(true);
        await expect(page.locator('#root')).not.toBeEmpty();
        await pageCoreReady(page);
        // The patch the app starts with is on the canvas: the bundle mounted the shell and the core's projection.
        await expect(page.locator('[data-canvas-node-root]').first()).toBeVisible();
        await expect(page.getByTestId('web-engine-pill')).toHaveCount(0);
        expect(pageErrors, 'no uncaught startup exceptions').toEqual([]);
    });

    test('a page reloaded on its first visit speaks of no new version', async ({ page }) => {
        // The reload comes while the first version is still being stored: in Firefox that was taken for a new one.
        await page.goto(CORE_PAGE);
        await pageCoreReady(page);
        await page.reload();
        await pageCoreReady(page);
        await touchPage(page);
        await page.evaluate(async () => { await navigator.serviceWorker.ready; });
        await page.waitForTimeout(1500);
        await expect(page.getByTestId('web-update')).toHaveCount(0);
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
    });

    test('a touch brings the engine in the AudioWorklet to life, and it is heard', async ({ page }) => {
        const consoleErrors: string[] = [];
        const consoleWarnings: string[] = [];
        page.on('console', (msg) => {
            if (msg.type() === 'error') consoleErrors.push(msg.text());
            else if (msg.type() === 'warning') consoleWarnings.push(msg.text());
        });
        const pageErrors: string[] = [];
        page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
        listenForAudioWords(page);
        await page.goto(CORE_PAGE);
        await pageCoreReady(page);
        const allowed = [...WARN_ALLOWLIST, ...(await noFilesWarnings(page)), ...unpackingWarnings(page)];

        // The page's sound starts on a person's touch, and the keys of the computer play once the keyboard is on.
        await touchPage(page);
        expect(await page.evaluate(() => (window as unknown as { __ojWebCore: { context: AudioContext } }).__ojWebCore.context.state)).toBe('running');
        await keyboardOn(page);
        await page.keyboard.down('KeyZ');
        await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
        await page.keyboard.up('KeyZ');
        await expect(page.getByTestId('web-engine-pill')).toHaveCount(0);

        expect(pageErrors, 'no uncaught exceptions while starting audio').toEqual([]);
        const unexpectedErrors = consoleErrors.filter((line) => !ERROR_ALLOWLIST.some((re) => re.test(line)));
        expect(unexpectedErrors, `unexpected console errors:\n${unexpectedErrors.join('\n')}`).toEqual([]);
        const unexpectedWarnings = consoleWarnings.filter((line) => !allowed.some((re) => re.test(line)));
        expect(unexpectedWarnings, `unexpected console warnings (not on allowlist):\n${unexpectedWarnings.join('\n')}`).toEqual([]);
    });

    test('browser export downloads a valid 24-bit WAV blob', async ({ page }) => {
        test.setTimeout(90_000);
        await openCoreStarter(page, 'Paper Sketch');
        const downloadPromise = page.waitForEvent('download', { timeout: 60_000 });
        await page.getByRole('button', { name: 'Export song' }).click();
        const download = await downloadPromise;
        const stream = await download.createReadStream();
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
        const bytes = Buffer.concat(chunks);

        expect(download.suggestedFilename()).toMatch(/\.wav$/i);
        expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
        expect(bytes.subarray(8, 12).toString('ascii')).toBe('WAVE');
        expect(bytes.readUInt16LE(20)).toBe(1);
        expect(bytes.readUInt16LE(22)).toBe(2);
        expect(bytes.readUInt16LE(34)).toBe(24);
        expect(bytes.subarray(36, 40).toString('ascii')).toBe('data');
        expect(bytes.length).toBeGreaterThan(44);
        assertAudiblePeak(decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
    });

    test('First Light starter exports in-browser @slow', async ({ page }) => {
        test.setTimeout(180_000);
        await openCoreStarter(page, 'First Light');
        await expect(page.locator('.arrangement-track')).toHaveCount(5);
        const downloadPromise = page.waitForEvent('download', { timeout: 150_000 });
        await page.getByRole('button', { name: 'Export song' }).click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toMatch(/first[ -]light.*\.wav$/i);
    });
});
