import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, settleField, showArrangement } from './journeys/coreSupport';

/** What is said to a chosen clip and changes its sound: brought to full level, and played backwards, on the page's own engine. */

interface Clip { sourceId: string; sourceStart?: number; gain?: number; startTick: number }
interface Note { tick: number; durTick: number; pitch: number }
interface Song { sources: Record<string, { name: string; kind: string; notes?: Note[] }>; tracks: { clips: Clip[] }[] }
type Bridge = { __openjammerE2E: { snapshot(): Song | null; agentTool(name: string, args: unknown): Promise<{ ok: boolean }> } };

const last = (page: Page) => page.evaluate(() => {
    const song = (window as unknown as Bridge).__openjammerE2E.snapshot();
    const clip = song?.tracks.at(-1)?.clips.at(-1);
    return { gain: clip?.gain ?? 1, name: clip && song!.sources[clip.sourceId]!.name };
});
const clip = (page: Page) => page.locator('.arrangement-track').last().locator('.arrangement-clip').last();

/** Four seconds under the last lane: silence for two and a half, then a tone whose top is at `top` of full level. */
async function dropTone(page: Page, top: number): Promise<void> {
    await page.evaluate((level) => {
        const rate = 48_000;
        const frames = 4 * rate;
        const wav = new DataView(new ArrayBuffer(44 + frames * 4));
        const words = (from: number, text: string) => [...text].forEach((letter, i) => wav.setUint8(from + i, letter.charCodeAt(0)));
        words(0, 'RIFF'); wav.setUint32(4, 36 + frames * 4, true); words(8, 'WAVEfmt ');
        wav.setUint32(16, 16, true); wav.setUint16(20, 3, true); wav.setUint16(22, 1, true);
        wav.setUint32(24, rate, true); wav.setUint32(28, rate * 4, true); wav.setUint16(32, 4, true); wav.setUint16(34, 32, true);
        words(36, 'data'); wav.setUint32(40, frames * 4, true);
        for (let i = 2.5 * rate; i < frames; i++) wav.setFloat32(44 + i * 4, level * Math.sin((2 * Math.PI * 440 * i) / rate), true);
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([wav.buffer], 'Tone.wav', { type: 'audio/wav' }));
        const box = [...document.querySelectorAll('.arrangement-lane')].at(-1)!.getBoundingClientRect();
        for (const type of ['dragenter', 'dragover', 'drop']) {
            document.querySelector('.arrangement-timeline-content')!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: box.left + 1, clientY: box.bottom + 30 }));
        }
    }, top);
    await expect.poll(async () => (await last(page)).name).toBe('Tone');
}

async function say(page: Page, words: string): Promise<void> {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
}

/** How loud the first second is, played from the start of the song. */
async function firstSecond(page: Page): Promise<number> {
    await page.keyboard.press('Home');
    await page.keyboard.press('Space');
    let most = 0;
    // Each look takes a third of a second.
    for (let i = 0; i < 4; i++) most = Math.max(most, await loudness(page));
    await page.keyboard.press('Space');
    return most;
}

test('a chosen sound is brought to full level and played backwards, each in one step', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await showArrangement(page);
    await dropTone(page, 0.5);
    await settleField(page);
    await clip(page).click({ position: { x: 40, y: 12 } });

    // Half of full level: twice as loud, less the decibel that is left free.
    await say(page, 'normalize');
    await expect.poll(async () => (await last(page)).gain).toBeCloseTo(2 * 10 ** (-1 / 20), 3);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await last(page)).gain).toBe(1);

    expect(await firstSecond(page)).toBeLessThan(0.001);
    await say(page, 'reverse');
    await expect.poll(async () => (await last(page)).name).toBe('Tone reversed');
    await expect.poll(() => firstSecond(page), { timeout: 20_000 }).toBeGreaterThan(0.01);
    await say(page, 'reverse');
    await expect.poll(async () => (await last(page)).name).toBe('Tone');
    await expect.poll(() => firstSecond(page), { timeout: 20_000 }).toBeLessThan(0.001);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await last(page)).name).toBe('Tone reversed');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await last(page)).name).toBe('Tone');
});

test('a sound too quiet for the line on its clip is made louder itself', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await showArrangement(page);
    await dropTone(page, 0.01);
    await settleField(page);
    await clip(page).click({ position: { x: 40, y: 12 } });
    const source = () => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot()!.tracks.at(-1)!.clips.at(-1)!.sourceId);
    const quiet = await source();
    await say(page, 'normalize');
    await expect.poll(source).not.toBe(quiet);
    expect(await last(page)).toEqual({ gain: 1, name: 'Tone' });
    // Done already: nothing is left to do.
    const loud = await source();
    await say(page, 'normalize');
    await page.waitForTimeout(500);
    expect(await source()).toBe(loud);
    expect((await last(page)).gain).toBeCloseTo(1, 2);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(source).toBe(quiet);
});

test('the notes of a chosen clip are played from the last to the first', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: 'track riff -> synth\nnotes riff 1 C3:1 E3:1 G3:2' }).then(({ ok }) => ok))).toBe(true);
    await showArrangement(page);
    await settleField(page);
    const tune = () => page.evaluate(() => Object.values((window as unknown as Bridge).__openjammerE2E.snapshot()!.sources).find(({ kind }) => kind === 'midi')!.notes!.toSorted((a, b) => a.tick - b.tick).map(({ pitch, tick }) => [pitch, tick]));
    const before = await tune();
    await clip(page).click({ position: { x: 40, y: 12 } });
    await say(page, 'reverse');
    await expect.poll(async () => (await tune()).map(([pitch]) => pitch)).toEqual(before.map(([pitch]) => pitch).toReversed());
    expect((await tune())[0]![1]).toBe(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(tune).toEqual(before);
});
