import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/** A webcam in the page: Chromium's test camera, a moving picture on green. */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');
test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium has a test camera');
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

const edit = (page: Page, lines: string[]) =>
    page.evaluate((lines) => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> } }).__openjammerE2E.agentTool('edit', { lines }), lines.join('\n'));

test('a webcam is on its card and on a Screen, and is off once its node goes', async ({ page }) => {
    await page.addInitScript(() => {
        const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        const streams: MediaStream[] = [];
        Object.assign(window, { __cameras: () => streams.flatMap((stream) => stream.getTracks()).filter((track) => track.readyState === 'live').length });
        navigator.mediaDevices.getUserMedia = async (wanted) => {
            const stream = await open(wanted);
            streams.push(stream);
            return stream;
        };
    });
    const live = () => page.evaluate(() => (window as unknown as { __cameras(): number }).__cameras());
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(1000, 120);
    expect(await live()).toBe(0);

    const made = await edit(page, ['node cam video.in', 'node screen picture.out', 'wire cam.picture -> screen.picture']);
    expect(made.ok, made.text).toBe(true);
    const shown = page.locator('[data-picture-out="screen"] canvas');
    await expect(shown).toBeVisible();
    // It moves: what is seen changes with nothing edited.
    const colours = await shown.evaluate(async (canvas: HTMLCanvasElement) => {
        const seen = new Set<string>();
        const until = performance.now() + 2000;
        while (performance.now() < until) {
            const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
            let sum = 0;
            for (let i = 0; i < data.length; i += 4) sum = (sum * 31 + data[i]! + data[i + 1]! * 3) % 1_000_003;
            seen.add(String(sum));
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        return seen.size;
    });
    expect(colours).toBeGreaterThan(10);
    expect(await live()).toBe(1);

    const card = page.locator('[data-canvas-node-root="cam"]');
    await expect(card.locator('canvas')).toBeVisible();
    await card.getByRole('combobox').click();
    await expect(page.getByRole('option', { name: /fake_device/ }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    if (process.env.OJ_SHOT) await page.screenshot({ path: process.env.OJ_SHOT });

    expect((await edit(page, ['del cam'])).ok).toBe(true);
    await expect.poll(live).toBe(0);
});
