import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, loudness, settleField, showArrangement } from './journeys/coreSupport';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/** Sound files as people have them, where the system reads none of them: a Linux computer without its codecs. */

const FILES = ['tone.wav', 'tone-24.wav', 'tone-32.wav', 'tone-24.aiff', 'tone.caf', 'tone.flac', 'tone.mp3', 'tone.m4a', 'tone.ogg', 'tone-opus.ogg'];
const file = (name: string) => readFileSync(new URL(`../core/oj-sound/tests/files/${name}`, import.meta.url));

interface Song { sources: Record<string, { name: string; frames?: number; sampleRate?: number; blob?: string }>; tracks: { clips: unknown[] }[] }
type Bridge = { __openjammerE2E: { snapshot(): Song | null } };
const song = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot());

/** The page as it is where nothing but ours reads a sound file. */
const noCodecs = (page: Page) => page.addInitScript(() => {
    BaseAudioContext.prototype.decodeAudioData = () => Promise.reject(new DOMException('Unable to decode audio data', 'EncodingError'));
});

/** Let them all go on the timeline, and wait until each is a source of the song, kept as it was made. */
async function dropAll(page: Page): Promise<void> {
    const sources = async () => Object.values((await song(page))?.sources ?? {}).filter(({ name }) => name.startsWith('tone'));
    await page.evaluate((files) => {
        const dataTransfer = new DataTransfer();
        for (const { name, base64 } of files) dataTransfer.items.add(new File([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))], name));
        const box = document.querySelector('.arrangement-timeline-content')!.getBoundingClientRect();
        for (const type of ['dragenter', 'dragover', 'drop']) {
            document.querySelector('.arrangement-timeline-content')!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: box.left + 1, clientY: box.bottom - 5 }));
        }
    }, FILES.map((name) => ({ name, base64: file(name).toString('base64') })));
    await expect.poll(async () => (await sources()).length, { timeout: 30_000 }).toBe(FILES.length);
    const made = await sources();
    expect(made.map(({ blob = '' }) => blob.slice(blob.lastIndexOf(':') + 1)).sort()).toEqual([...FILES].sort());
    // All of each, at its own rate.
    for (const { frames = 0, sampleRate = 1 } of made) expect(frames / sampleRate).toBeGreaterThan(0.19);
}

test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await noCodecs(page);
});

test('every kind of sound file goes into the song and on the shelf with nothing of the system', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await settleField(page);
    await dropAll(page);
    await page.locator('.oj-transport__play').click();
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);

    // For the shelf the page reads them itself, as it does for a pad.
    await page.keyboard.press('Control+b');
    await expect(page.getByRole('region', { name: 'Library' })).toBeVisible();
    await expect(page.locator('[data-sound]')).toHaveCount(FILES.length);
    await page.locator('[data-core-library-files]').setInputFiles(['tone.mp3', 'tone-opus.ogg', 'tone-24.wav'].map((name) => ({ name: `Shelf ${name}`, mimeType: 'audio/x', buffer: file(name) })));
    await expect(page.locator('[data-sound]')).toHaveCount(FILES.length + 3);
});

test.describe('on the computer’s own engine', () => {
    test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build -p oj`');
    let dir = '';
    let engine: ChildProcess | null = null;
    test.afterEach(() => {
        engine?.kill();
        rmSync(dir, { recursive: true, force: true });
    });

    test('every kind of sound file goes into the song there too', async ({ page }) => {
        dir = mkdtempSync(join(tmpdir(), 'oj-e2e-formats-'));
        const patch = join(dir, 'song.oj');
        writeFileSync(patch, 'node t ctl.transport\nnode out audio.out\n');
        engine = spawn(OJ!, ['serve', patch, '--device', 'null', '--ws', '127.0.0.1:0'], { cwd: dir, stdio: 'ignore' });
        const door = () => (existsSync(`${patch}.ws`) ? readFileSync(`${patch}.ws`, 'utf8').trim() : '');
        await expect.poll(() => door().includes(' '), { timeout: 60_000 }).toBe(true);
        const [url, word] = door().split(/\s+/) as [string, string];
        await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
        await showArrangement(page);
        await dropAll(page);
    });
});
