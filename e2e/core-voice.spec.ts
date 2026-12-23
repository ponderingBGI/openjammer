import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/**
 * Talking on the canvas, on the engine in the page: hold Ctrl+K or the pebble,
 * speak, let go. The microphone is a tone and the recogniser is played by the
 * test (the real one fetches its model from Hugging Face); everything between
 * them is the app's own.
 */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');

const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const field = (page: Page) => page.getByRole('dialog', { name: 'Ask' });
const string = (page: Page) => field(page).locator('.ask-strand');

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        const open = async () => {
            const context = new AudioContext();
            await context.resume();
            const tone = new OscillatorNode(context, { frequency: 220 });
            const out = context.createMediaStreamDestination();
            tone.connect(out);
            tone.start();
            return out.stream;
        };
        Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { value: open });
        const Real = window.Worker;
        window.Worker = new Proxy(Real, {
            construct(target, [url, options]: [string | URL, WorkerOptions?]) {
                if (!String(url).includes('recogniser')) return new target(url, options);
                const played = { onmessage: null as ((event: { data: unknown }) => void) | null, terminate() {}, postMessage: ({ id, sound }: { id: number; sound?: Float32Array }) => void (sound && setTimeout(() => played.onmessage?.({ data: { id, words: 'Add reverb.' } }), 300)) };
                return played;
            },
        });
    });
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
});

test('a held key listens, and what is said by its name is done with nobody signed in', async ({ page }) => {
    const synth = (await node(page, 'synth').boundingBox())!;
    await page.mouse.move(synth.x + synth.width / 2, synth.y + 12);
    await page.keyboard.down('Control');
    await page.keyboard.down('k');
    await expect(string(page)).toHaveAttribute('data-mood', 'listening');
    await page.waitForTimeout(500);
    await page.keyboard.up('k');
    await page.keyboard.up('Control');
    await expect(field(page)).toHaveCount(0);
    await expect(node(page, 'reverb')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Add Reverb' })).toBeVisible();
    // It is seen landing, though this small window has no room left for all of it.
    const reverb = (await node(page, 'reverb').boundingBox())!;
    expect(reverb.y + reverb.height / 2).toBeLessThan(page.viewportSize()!.height);
});

test('a tap is for typing, and Escape while talking forgets what was said', async ({ page }) => {
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('combobox', { name: 'Say what you want' })).toBeFocused();
    await expect(string(page)).toHaveAttribute('data-mood', 'still');
    // Held again in the open field, the same key listens.
    await page.keyboard.down('Control');
    await page.keyboard.down('k');
    await expect(string(page)).toHaveAttribute('data-mood', 'listening');
    await page.keyboard.press('Escape');
    await page.keyboard.up('k');
    await page.keyboard.up('Control');
    await expect(field(page)).toHaveCount(0);
    await page.waitForTimeout(700);
    await expect(node(page, 'reverb')).toHaveCount(0);
});

test('the pebble listens for as long as it is held', async ({ page }) => {
    const pebble = (await page.getByRole('button', { name: 'Ask', exact: true }).boundingBox())!;
    await page.mouse.move(pebble.x + pebble.width / 2, pebble.y + pebble.height / 2);
    await page.mouse.down();
    await expect(string(page)).toHaveAttribute('data-mood', 'listening');
    await page.waitForTimeout(500);
    await page.mouse.up();
    await expect(node(page, 'reverb')).toBeVisible();
});
