import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loadSound } from './helpers/loadSound';
import { tone } from './helpers/shelf';

/** What a hand presses on a card in a set: Mute on the Speaker and the Microphone, and Space after any of them. */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

async function add(page: Page, name: string, node: string): Promise<void> {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(name);
    await expect(page.getByRole('option').first()).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator(`[data-canvas-node-root="${node}"]`)).toBeVisible();
}

test('one press mutes the Speaker or the Microphone on its resting card, and one undo each gives it back', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="out"]')).toBeVisible({ timeout: 30_000 });
    await add(page, 'microphone', 'in');
    for (const [node, what] of [['out', 'speaker'], ['in', 'Microphone']] as const) {
        const card = page.locator(`[data-canvas-node-root="${node}"]`);
        await card.getByRole('button', { name: `Mute ${what}` }).click();
        await expect(card.getByRole('button', { name: `Unmute ${what}` })).toHaveAttribute('aria-pressed', 'true');
        await page.keyboard.press('Control+z');
        await expect(card.getByRole('button', { name: `Mute ${what}` })).toHaveAttribute('aria-pressed', 'false');
    }
});

test('Space plays the song after a button on a card was pressed with the mouse', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="out"]')).toBeVisible({ timeout: 30_000 });
    await add(page, 'sample', 'sample');
    await loadSound(page, 'sample', { name: 'tone.wav', mimeType: 'audio/wav', buffer: tone(440, 0.2) });
    await page.getByRole('button', { name: 'sample: fire play' }).click();
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: /^(Stop|Pause)$/ }).first()).toBeVisible();
});

test('while the browser asks about the microphone everything goes on, and an answer that comes too late opens nothing', async ({ page }) => {
    // A browser whose question stands until the test answers it, with yes.
    await page.addInitScript(() => {
        let yes = () => undefined as void;
        const answered = new Promise<void>((resolve) => (yes = resolve));
        const asked: MediaStream[] = [];
        Object.assign(window, { answer: yes, asked });
        navigator.mediaDevices.getUserMedia = async () => {
            await answered;
            const stream = new AudioContext().createMediaStreamDestination().stream;
            asked.push(stream);
            return stream;
        };
    });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="out"]')).toBeVisible({ timeout: 30_000 });
    await add(page, 'microphone', 'in');
    // Edits and the song go through, and back.
    await add(page, 'sample', 'sample');
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: /^(Stop|Pause)$/ }).first()).toBeVisible();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect(page.locator('[data-canvas-node-root="in"]')).toHaveCount(0);
    // The card is gone: what the browser gives now is let go again.
    const live = () => page.evaluate(() => {
        const { asked } = window as unknown as { asked: MediaStream[] };
        return [asked.length > 0, asked.some((stream) => stream.getTracks().some((track) => track.readyState === 'live'))];
    });
    await page.evaluate(() => (window as unknown as { answer(): void }).answer());
    await expect.poll(live).toEqual([true, false]);
});
