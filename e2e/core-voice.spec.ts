import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/**
 * Talking on the canvas, on the engine in the page: hold Ctrl+K or the pebble,
 * and speak. The microphone is a tone and the recogniser is played by the
 * test (the real one fetches its model from Hugging Face); everything between
 * them is the app's own.
 */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');

const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const field = (page: Page) => page.getByRole('dialog', { name: 'Ask' });

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const key = (page: Page) => page.getByLabel('A key from Claude, OpenAI or OpenRouter');
const talking = (page: Page) => page.getByRole('group', { name: 'Talking with the assistant' });
const pebble = (page: Page) => page.getByRole('button', { name: 'Ask', exact: true });

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        const open = async () => {
            const context = new AudioContext();
            await context.resume();
            const tone = new OscillatorNode(context, { frequency: 220 });
            const out = context.createMediaStreamDestination();
            // A quiet room, and after a second somebody who speaks for one.
            const voice = new GainNode(context, { gain: 0 });
            voice.gain.setValueAtTime(0.5, context.currentTime + 1).setValueAtTime(0, context.currentTime + 2);
            tone.connect(voice).connect(out);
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
    // Somebody to talk with.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Who does the asking');
    await page.keyboard.press('Enter');
    await key(page).fill(KEY);
    await expect(field(page)).toHaveCount(0);
});

test('held, the key talks with the assistant: what is said by its name is done, a press only mutes them, and the cross ends it', async ({ page }) => {
    await page.keyboard.down('Control');
    await page.keyboard.down('k');
    await expect(talking(page)).toBeVisible();
    await page.keyboard.up('k');
    await page.keyboard.up('Control');
    await expect(field(page)).toHaveCount(0);
    // It hears them with nothing held, and knows by a pause that they are done.
    await expect(node(page, 'reverb')).toBeVisible();
    await expect(talking(page)).toContainText('Add Reverb');
    await talking(page).getByRole('button', { name: 'Mute yourself' }).first().click();
    // What it said is still there to read.
    await expect(talking(page)).toContainText('Add Reverb');
    await expect(talking(page).getByRole('button', { name: 'Mute yourself' })).toHaveCount(0);
    await talking(page).getByRole('button', { name: 'Talk' }).first().click();
    await expect(talking(page).getByRole('button', { name: 'Mute yourself' }).first()).toBeVisible();
    await talking(page).getByRole('button', { name: 'End the talk' }).click();
    await expect(talking(page)).toHaveCount(0);
    await expect(pebble(page)).toBeVisible();
});

test('a tap is for typing, and held in the open field the same key talks', async ({ page }) => {
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('combobox', { name: 'Say what you want' })).toBeFocused();
    await expect(talking(page)).toHaveCount(0);
    await page.keyboard.down('Control');
    await page.keyboard.down('k');
    await expect(talking(page)).toBeVisible();
    await page.keyboard.up('k');
    await page.keyboard.up('Control');
    await expect(field(page)).toHaveCount(0);
});

test('the pebble talks once it is held, and stays open when it is let go', async ({ page }) => {
    const { x, y, width, height } = (await pebble(page).boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await expect(talking(page)).toBeVisible();
    await page.mouse.up();
    await expect(node(page, 'reverb')).toBeVisible();
    await expect(talking(page)).toBeVisible();
});

test('held with nobody to talk with yet, it asks who that is to be, and then they talk', async ({ page }) => {
    await page.reload();
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await page.keyboard.down('Control');
    await page.keyboard.down('k');
    await expect(key(page)).toBeVisible();
    await page.keyboard.up('k');
    await page.keyboard.up('Control');
    await key(page).fill(KEY);
    await expect(talking(page)).toBeVisible();
    await expect(node(page, 'reverb')).toBeVisible();
});
