import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, historyLength, loudness, settleField } from './journeys/coreSupport';

/**
 * Takes over each other on a lane: gone through by key, chosen by a swipe over
 * them where they lie open, and heard so on the page's own engine.
 */

interface Clip { id: string; sourceId: string; startTick: number; lengthTick: number; layerIndex?: number }
type Bridge = { __openjammerE2E: { snapshot(): { tracks: { clips: Clip[] }[] } } };

const lane = (page: Page) => page.locator('.arrangement-track').last();
const badge = (page: Page) => lane(page).locator('.arrangement-clip-take');
const takes = (page: Page) => page.locator('.arrangement-take');
const clipsOf = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot().tracks.at(-1)!.clips);

/** Eight seconds of a tone, this loud, over the start of a lane: the last, or below it. */
async function dropTake(page: Page, name: string, level: number, below = false): Promise<void> {
    await page.evaluate(({ name, level, below }) => {
        const under = [...document.querySelectorAll('.arrangement-lane')].at(-1)!;
        const box = under.getBoundingClientRect();
        const rate = 48_000;
        const frames = rate * 8;
        const wav = new DataView(new ArrayBuffer(44 + frames * 2));
        const words = (from: number, text: string) => [...text].forEach((letter, i) => wav.setUint8(from + i, letter.charCodeAt(0)));
        words(0, 'RIFF'); wav.setUint32(4, 36 + frames * 2, true); words(8, 'WAVEfmt ');
        wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
        wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
        words(36, 'data'); wav.setUint32(40, frames * 2, true);
        for (let i = 0; i < frames; i++) wav.setInt16(44 + i * 2, level * 30_000 * Math.sin((2 * Math.PI * 220 * i) / rate), true);
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([wav.buffer], name, { type: 'audio/wav' }));
        const on = below ? document.querySelector('.arrangement-timeline-content')! : under;
        for (const type of ['dragenter', 'dragover', 'drop']) {
            on.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: box.left + 1, clientY: below ? box.bottom + 30 : box.top + 20 }));
        }
    }, { name, level, below });
}

/** Two takes on a lane of their own: a quiet one, and a loud one that came after it. */
test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await bootCore(page, { project: 'example' });
    const lanes = await page.locator('.arrangement-track').count();
    await dropTake(page, 'Quiet.wav', 0.02, true);
    await expect(page.locator('.arrangement-track')).toHaveCount(lanes + 1);
    await dropTake(page, 'Loud.wav', 0.6);
    await expect.poll(async () => (await clipsOf(page)).length).toBe(2);
    await settleField(page);
    // Both begin together, and nothing else is heard.
    const [a, b] = await clipsOf(page);
    expect(a!.startTick).toBe(b!.startTick);
});

test('a key goes from take to take while the song plays, and each is heard alone', async ({ page }) => {
    await lane(page).locator('.arrangement-clip').first().click({ position: { x: 60, y: 6 } });
    const quiet = (await clipsOf(page))[0]!.sourceId;
    await page.keyboard.press('.');
    await expect(badge(page)).toHaveText('1/2');
    expect((await clipsOf(page)).find((clip) => clip.layerIndex)!.sourceId).toBe(quiet);
    await page.locator('.oj-transport__play').click();
    await page.waitForTimeout(500);
    const before = await loudness(page);
    await page.keyboard.press('.');
    await expect(badge(page)).toHaveText('2/2');
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(before * 3);
    await page.keyboard.press(',');
    await expect(badge(page)).toHaveText('1/2');
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeLessThan(before * 1.5);
});

test('open under the lane, a swipe over a take chooses it there, one step of undo', async ({ page }) => {
    await lane(page).locator('.arrangement-clip').first().click({ position: { x: 60, y: 6 } });
    await page.keyboard.press('.');
    await badge(page).click();
    await expect(takes(page)).toHaveCount(2);
    const steps = await historyLength(page);
    const box = (await takes(page).nth(1).boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('.arrangement-take__heard')).toHaveCount(3);
    expect(await historyLength(page)).toBe(steps + 1);
    // A press on it further on: heard there too, as far as the choice there reached.
    await takes(page).nth(1).click({ position: { x: box.width * 0.8, y: box.height / 2 } });
    await expect(page.locator('.arrangement-take__heard')).toHaveCount(2);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.arrangement-take__heard')).toHaveCount(3);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.arrangement-take__heard')).toHaveCount(1);
    await expect(takes(page).first()).toHaveAttribute('aria-pressed', 'true');
});

test('what is heard of the takes is kept, and the rest goes', async ({ page }) => {
    const first = lane(page).locator('.arrangement-clip').first();
    await first.click({ position: { x: 60, y: 6 } });
    await page.keyboard.press('.');
    const top = lane(page).locator('.arrangement-clip');
    await top.click({ position: { x: 90, y: 6 } });
    const box = (await top.boundingBox())!;
    await page.mouse.move(box.x + 60, box.y + box.height / 2);
    await page.mouse.down({ button: 'right' });
    await page.getByRole('menu').waitFor();
    await page.mouse.move(box.x + 60 + 44, box.y + box.height / 2 + 44, { steps: 3 });
    await page.mouse.up({ button: 'right' });
    await expect.poll(async () => (await clipsOf(page)).length).toBe(1);
    expect((await clipsOf(page))[0]!.layerIndex).toBeUndefined();
    await expect(badge(page)).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await clipsOf(page)).length).toBe(3);
});
