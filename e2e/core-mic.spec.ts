import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import type { Arrangement } from '../src/song/types';
import { loudness } from './journeys/coreSupport';

/** Singing into the page: Chromium's test microphone plays a file, a voice of two seconds every ten. */

const RATE = 48_000;
function voice(): Buffer {
    const wav = Buffer.alloc(44 + RATE * 10 * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
    for (let i = RATE; i < RATE * 3; i++) wav.writeInt16LE(Math.round(9000 * Math.sin(i / 30)), 44 + i * 2);
    return wav;
}
const file = join(mkdtempSync(join(tmpdir(), 'oj-mic-')), 'voice.wav');
writeFileSync(file, voice());

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');
test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium has a test microphone');
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${file}`] } });

const edit = (page: Page, lines: string[]) =>
    page.evaluate((lines) => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> } }).__openjammerE2E.agentTool('edit', { lines }), lines.join('\n'));

/** Something was sung while the song stood: it is over, in no lane, and fetched by its words. */
async function fetchSung(page: Page) {
    const fetched = page.getByRole('option', { name: 'Get back what I just sang' });
    await expect(async () => {
        await page.keyboard.press('Control+k');
        await page.keyboard.type('get back what i just sang');
        try {
            await expect(fetched).toBeVisible({ timeout: 500 });
        } finally {
            await page.keyboard.press('Escape');
        }
    }).toPass({ timeout: 20_000 });
    // Two seconds of voice, and three of silence that end it.
    await page.waitForTimeout(5500);
    await expect(page.getByTestId('ink')).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('get back what i just sang');
    await expect(fetched).toBeVisible();
    await page.keyboard.press('Enter');
}

test('what is sung while the song stands is in nobody\'s way, is fetched into the timeline, and one press keeps it there', async ({ page }) => {
    // This browser's microphone was shut last time: it opens with a pluck, not by itself.
    await page.addInitScript(() => localStorage.setItem('openjammer-input', 'off'));
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(1000, 120);
    expect((await edit(page, ['node mic audio.in'])).ok).toBe(true);
    const card = page.locator('[data-canvas-node-root="mic"]');
    const string = card.getByRole('button', { name: /^Listen with/ });
    await string.click();
    await expect(card.getByRole('img', { name: /hears$/ })).toBeVisible();

    const ink = page.getByTestId('ink');
    await fetchSung(page);
    await expect(ink).toBeVisible();
    // Two seconds are a bar, and it stands still: the voice is over.
    const bar = await page.locator('.oj-time-ruler__mark.is-bar').evaluateAll((marks) => marks[1]!.getBoundingClientRect().x - marks[0]!.getBoundingClientRect().x);
    const width = async () => (await ink.boundingBox())!.width / bar;
    await expect.poll(width, { timeout: 15_000 }).toBeGreaterThan(1);
    await expect.poll(async () => { const before = await width(); await page.waitForTimeout(500); return (await width()) - before; }).toBe(0);
    const sung = (await ink.boundingBox())!;
    expect(sung.width / bar).toBeLessThan(1.3);

    await page.keyboard.press('Enter');
    const clip = page.locator('.arrangement-clip[data-clip-id]');
    await expect(clip).toHaveCount(1);
    await expect(ink).toHaveCount(0);
    const kept = (await clip.boundingBox())!;
    expect(Math.abs(kept.x - sung.x)).toBeLessThan(3);
    expect(Math.abs(kept.width - sung.width)).toBeLessThan(4);
    if (process.env.OJ_SHOT) await page.screenshot({ path: process.env.OJ_SHOT });

    // One step back and forth. Undone it is out of sight, or the next Play would bring it back.
    await page.keyboard.press('Control+z');
    await expect(clip).toHaveCount(0);
    await expect(ink).toHaveCount(0);
    await page.keyboard.press('Control+Shift+z');
    await expect(clip).toHaveCount(1);
});

test('what is sung to the song stays on its beats when the song gets another tempo', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('openjammer-input', 'off'));
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(1000, 120);
    expect((await edit(page, ['node mic audio.in'])).ok).toBe(true);
    await page.locator('[data-canvas-node-root="mic"]').getByRole('button', { name: /^Listen with/ }).click();
    expect((await edit(page, ['track riff -> synth', 'notes riff 1 x8 C3 E3 G3 E3'])).ok).toBe(true);
    const ink = page.getByTestId('ink');
    await page.keyboard.press('Space');
    await expect(ink).toBeVisible({ timeout: 15_000 });
    const song = () => page.evaluate(() => (window as unknown as { __openjammerE2E: { snapshot(): Arrangement } }).__openjammerE2E.snapshot());
    // Its two seconds are over a while before the voice comes again.
    await page.waitForTimeout(3500);
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    const takes = (arr: Arrangement) => arr.tracks.flatMap((track) => track.clips.filter((clip) => arr.sources![clip.sourceId]!.kind === 'audio').map((clip) => ({ track: track.id, clip })));
    await expect.poll(async () => takes(await song()).length).toBe(1);
    const sung = await song();
    const [take] = takes(sung);
    expect(sung.sources![take!.clip.sourceId]).toMatchObject({ kind: 'audio', naturalBpm: 120 });

    /** How loud the take is in the song, from its start on, at this tempo. */
    const heard = async (bpm: number) => {
        await expect.poll(async () => (await song()).tempoBpm).toBe(bpm);
        return page.evaluate(async ([node, beat]) => {
            const { session } = (window as unknown as { __ojCore: { session: { transport(words: string, node?: string): Promise<unknown>; tap(ref: string, since?: number): Promise<{ frame: number; samples: Float32Array } | string> } } }).__ojCore;
            await session.transport(`seek ${beat}`);
            await session.transport('play');
            await new Promise((resolve) => setTimeout(resolve, 600));
            const from = await session.tap(`${node}.audio`);
            await new Promise((resolve) => setTimeout(resolve, 200));
            const tapped = typeof from === 'string' ? from : await session.tap(`${node}.audio`, from.frame);
            await session.transport('stop');
            return typeof tapped === 'string' ? tapped : Math.max(...tapped.samples.map(Math.abs));
        }, [take!.track, take!.clip.startTick / 960] as const);
    };
    expect(await heard(120)).toBeGreaterThan(0.1);
    expect((await edit(page, ['tempo 90'])).ok).toBe(true);
    expect(await heard(90)).toBeGreaterThan(0.1);
    expect(takes(await song())).toEqual([take]);
});

test('what was sung is still there after a reload, and is kept from there', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('openjammer-input', 'off'));
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(1000, 120);
    expect((await edit(page, ['node mic audio.in'])).ok).toBe(true);
    await page.locator('[data-canvas-node-root="mic"]').getByRole('button', { name: /^Listen with/ }).click();
    const ink = page.getByTestId('ink');
    await fetchSung(page);
    await expect(ink).toBeVisible();
    // It is written once it is over.
    const written = () => page.evaluate(() => new Promise<number>((resolve) => {
        const open = indexedDB.open('openjammer-ink', 1);
        open.onsuccess = () => {
            const all = open.result.transaction('sounds').objectStore('sounds').count();
            all.onsuccess = () => { open.result.close(); resolve(all.result); };
        };
    }));
    await expect.poll(written, { timeout: 15_000 }).toBe(1);
    const sung = (await ink.boundingBox())!;

    // The microphone is shut now, so this is no new one.
    await page.reload();
    await expect(ink).toHaveCount(1, { timeout: 30_000 });
    expect(Math.abs((await ink.boundingBox())!.width - sung.width)).toBeLessThan(4);
    await page.keyboard.press('Enter');
    await expect(page.locator('.arrangement-clip[data-clip-id]')).toHaveCount(1);
    await expect.poll(written).toBe(0);
});

test('record on a looper opens its microphone, and the loop is heard without the voice as it is sung', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('openjammer-input', 'off'));
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(1000, 120);
    expect((await edit(page, ['node mic audio.in'])).ok).toBe(true);
    const mic = page.locator('[data-canvas-node-root="mic"]');
    await expect(mic.getByRole('button', { name: /^Listen with/ })).toBeVisible();
    await mic.click({ position: { x: 12, y: 12 } });
    await page.keyboard.press('Control+k');
    await page.keyboard.type('looper');
    await page.keyboard.press('Enter');

    const press = page.locator('[data-looper-press]');
    await expect(press).toBeVisible();
    await press.click();
    await expect(mic.getByRole('img', { name: /hears$/ })).toBeVisible();
    // The voice comes once in ten seconds, the length of a new loop.
    const state = (is: string) => expect(page.locator('[data-looper-state]')).toHaveAttribute('data-looper-state', is, { timeout: 15_000 });
    await state('2');
    let sung = 0;
    await expect.poll(async () => {
        const level = await loudness(page);
        const now = await page.locator('[data-looper-state]').getAttribute('data-looper-state');
        // Listened to into the first round of the loop, it is the loop that is heard.
        if (now === '2') sung = Math.max(sung, level);
        return now;
    }, { timeout: 15_000 }).not.toBe('2');
    expect(sung).toBeLessThan(0.001);
    await expect.poll(() => loudness(page), { timeout: 12_000 }).toBeGreaterThan(0.005);
});

test('record leaves a microphone shut that would come straight out of the speaker, and says so', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('openjammer-input', 'off'));
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect((await edit(page, ['node mic audio.in', 'node loop audio.looper', 'wire mic.audio -> loop.audio', 'wire loop.audio -> out.audio'])).ok).toBe(true);
    await page.locator('[data-looper-press]').click();
    await expect(page.locator('[data-looper-state]').getByRole('alert')).toContainText('The microphone is closed');
    await expect(page.locator('[data-looper-state]')).toHaveAttribute('data-looper-state', '0');
    const string = page.locator('[data-canvas-node-root="mic"]').getByRole('button', { name: /^Listen with/ });
    await expect(string).toBeVisible();
    if (process.env.OJ_SHOT) await page.screenshot({ path: process.env.OJ_SHOT });
    await string.click();
    await expect(page.locator('[data-looper-state]').getByRole('alert')).toHaveCount(0);
});

test('a guitar is added by name, and hearing yourself leads it to the speaker behind its effect', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(1000, 120);
    const say = async (words: string) => {
        await page.keyboard.press('Control+k');
        await page.keyboard.type(words);
        await expect(page.getByRole('option').first()).toBeVisible();
        await page.keyboard.press('Enter');
    };
    await say('guitar input');
    const guitar = page.locator('[data-canvas-node-root="guitar"]');
    await expect(guitar.getByRole('img', { name: /hears$/ })).toBeVisible();
    await say('distortion');
    await expect(page.locator('[data-canvas-node-root="distortion"]')).toBeVisible();
    // The test microphone is one the computer calls its default: that may take in the room.
    expect(await loudness(page)).toBeLessThan(0.001);
    await say('hear myself');
    await expect.poll(() => loudness(page), { timeout: 12_000 }).toBeGreaterThan(0.005);
    // Heard, there is nothing to ask for.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('hear yourself');
    await expect(page.getByRole('option', { name: 'Hear yourself' })).toHaveCount(0);
});

test('a voice is recorded into its track from bar 1, with a count-in', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('openjammer-input', 'off'));
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // It is heard through nothing but what is recorded of it, so Record opens it: no string to pluck.
    expect(await edit(page, ['node mic audio.in', 'track voice -> mic', 'tempo 240', 'record voice 1'])).toMatchObject({ ok: true });
    const ink = page.getByTestId('ink');
    await expect(ink).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(2500);
    expect(await edit(page, ['stop'])).toMatchObject({ ok: true });
    // Nobody pressed anything to keep it.
    const clip = page.locator('.arrangement-clip[data-clip-id]');
    await expect(clip).toHaveCount(1, { timeout: 10_000 });
    await expect(ink).toHaveCount(0);
    // Sung again over the same bars it is another take: the newest is heard, and the first when it is asked for.
    const takes = () => page.evaluate(async () => (await (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ text: string }> } }).__openjammerE2E.agentTool('look', { what: 'patch' })).text.split('\n').filter((line) => /^# voice has take/.test(line)).map((line) => line.replace(/ from .*?(?=, not heard|$)/, '')));
    expect(await edit(page, ['record voice from 1'])).toMatchObject({ ok: true });
    await expect(ink).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(3500);
    expect(await edit(page, ['stop'])).toMatchObject({ ok: true });
    await expect.poll(takes, { timeout: 10_000 }).toEqual(['# voice has take 1 of 2, not heard: another take is', '# voice has take 2 of 2']);
    expect(await edit(page, ['take voice 1'])).toMatchObject({ ok: true });
    expect((await takes())[0]).toBe('# voice has take 1 of 2');
});
