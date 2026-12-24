import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, loudness, settleField } from './journeys/coreSupport';

/** A loop let go on the timeline goes with the song: found out from its beat, heard on the page's own engine. */

interface Clip { sourceId: string; startTick: number; lengthTick: number }
interface Song { ppq?: number; tempoBpm: number; sources: Record<string, { naturalBpm?: number }>; tracks: { clips: Clip[] }[] }
type Bridge = { __openjammerE2E: { snapshot(): Song } };

const song = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot());
const clip = (page: Page) => page.locator('.arrangement-track').last().locator('.arrangement-clip').last();

/** What the last clip is: its beats, and the tempo its sound was made at. */
async function last(page: Page): Promise<{ beats: number; bpm?: number }> {
    const { ppq = 960, sources, tracks } = await song(page);
    const { lengthTick, sourceId } = tracks.at(-1)!.clips.at(-1)!;
    return { beats: lengthTick / ppq, bpm: sources[sourceId]!.naturalBpm };
}

/** Two bars of drums at 96 BPM, under the last lane. */
async function dropBeat(page: Page): Promise<void> {
    await page.evaluate(() => {
        const [rate, beat] = [48_000, 30_000];
        const frames = 8 * beat;
        const wav = new DataView(new ArrayBuffer(44 + frames * 2));
        const words = (from: number, text: string) => [...text].forEach((letter, i) => wav.setUint8(from + i, letter.charCodeAt(0)));
        words(0, 'RIFF'); wav.setUint32(4, 36 + frames * 2, true); words(8, 'WAVEfmt ');
        wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
        wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
        words(36, 'data'); wav.setUint32(40, frames * 2, true);
        for (let i = 0; i < frames; i++) {
            const [n, at] = [Math.floor(i / beat), i % beat];
            const hit = Math.exp(-at / 2_400) * Math.sin((2 * Math.PI * (n % 2 ? 190 : 60) * at) / rate);
            const hat = i % (beat / 2) < 1_200 ? 0.2 * Math.sin(i * i) * (1 - (i % (beat / 2)) / 1_200) : 0;
            wav.setInt16(44 + i * 2, 24_000 * (hit + hat) * 0.8, true);
        }
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([wav.buffer], 'Beat.wav', { type: 'audio/wav' }));
        const box = [...document.querySelectorAll('.arrangement-lane')].at(-1)!.getBoundingClientRect();
        for (const type of ['dragenter', 'dragover', 'drop']) {
            document.querySelector('.arrangement-timeline-content')!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: box.left + 1, clientY: box.bottom + 30 }));
        }
    });
}

test('a loop lands on its bars, goes with the tempo, and at its own speed when it is told to', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await bootCore(page, { project: 'example' });
    // The first sound of a song gives it its tempo.
    await dropBeat(page);
    await expect.poll(async () => (await song(page))?.tempoBpm).toBe(96);
    expect(await last(page)).toEqual({ beats: 8, bpm: 96 });
    await page.getByRole('button', { name: 'Tempo 96 BPM' }).click();
    await page.getByRole('spinbutton', { name: 'Tempo in BPM' }).fill('130');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await song(page)).tempoBpm).toBe(130);
    expect(await last(page)).toEqual({ beats: 8, bpm: 96 });
    // One that comes later goes with the song.
    const tracks = (await song(page)).tracks.length;
    await dropBeat(page);
    await expect.poll(async () => (await song(page)).tracks.length).toBe(tracks + 1);
    expect((await song(page)).tempoBpm).toBe(130);
    expect(await last(page)).toEqual({ beats: 8, bpm: 96 });
    await settleField(page);

    await page.locator('.oj-transport__play').click();
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
    await page.locator('.oj-transport__play').click();

    const tool = async () => {
        const box = (await clip(page).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down({ button: 'right' });
        await page.getByRole('menu').waitFor();
        await page.mouse.move(box.x + box.width / 2 + 44, box.y + box.height / 2 - 44, { steps: 3 });
        await page.mouse.up({ button: 'right' });
    };
    await clip(page).click({ position: { x: 20, y: 6 } });
    await tool();
    await expect.poll(async () => (await last(page)).bpm).toBeUndefined();
    // Back again it knows its own tempo, not the song's.
    await tool();
    await expect.poll(async () => (await last(page)).bpm).toBe(96);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await last(page)).bpm).toBeUndefined();
});
