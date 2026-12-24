import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { madeSong } from './helpers/madeSong';
import { askEngine, loudness, touchPage } from './journeys/coreSupport';

/**
 * From a beat into a song with one gesture (`audio.decks`): the button of the
 * song's card is pulled along its wave, and it takes over in time while the
 * sound goes on. At the end it is all that is heard, in its own tempo.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean; reasons?: string[] }> } } };
const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const said = async (page: Page, ref: string) => Number((await askEngine(page, `watch ${ref}`)).find((line) => line.startsWith(`value ${ref} `))?.split(' ')[2]);

/** Listen from now on; what it returns says the longest silence so far, in seconds. */
async function longestSilence(page: Page): Promise<() => Promise<number>> {
    // The probe that `loudness` leaves beside the engine's node.
    await loudness(page);
    await page.evaluate(() => {
        const web = (window as unknown as { __ojWebCore: { context: AudioContext; analyser: AnalyserNode } }).__ojWebCore;
        const heard = ((window as unknown as { __heard: { longest: number } }).__heard = { longest: 0 });
        const samples = new Float32Array(1024);
        let last = web.context.currentTime;
        setInterval(() => {
            web.analyser.getFloatTimeDomainData(samples);
            const now = web.context.currentTime;
            if (samples.some((sample) => Math.abs(sample) > 0.0005)) last = now;
            heard.longest = Math.max(heard.longest, now - last);
        }, 10);
    });
    return () => page.evaluate(() => (window as unknown as { __heard: { longest: number } }).__heard.longest);
}

test('a pad brings a row in, and its song plays and stops with it, in a page that draws nothing', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const edited = await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit([
        'node clock ctl.transport bpm=120 autoplay=1',
        'node beat note.steps s1=36 s2=42 s3=38 s4=42 length=4 beats=0.5', 'node kit audio.drums', 'wire beat.notes -> kit.notes',
        'node pad ctl.trigger', 'node song audio.player', 'node decks audio.decks bars=0 start=1',
        'wire kit.audio -> decks.in1', 'wire song.audio -> decks.in2', 'wire pad.press -> decks.go2', 'unwire out.audio', 'wire decks.audio -> out.audio',
    ]).then(({ ok }) => ok));
    expect(edited).toBe(true);
    await page.locator('[data-core-song-input="song"]').setInputFiles({ name: 'Late_Light.wav', mimeType: 'audio/wav', buffer: madeSong(126, 20) });
    await touchPage(page);
    await expect(node(page, 'song').locator('.song-deck')).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await expect.poll(() => said(page, 'decks.front')).toBe(1);
    // As in a tab that is not looked at.
    await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
    await askEngine(page, 'set pad.value 1');
    await expect.poll(() => said(page, 'decks.front')).toBe(2);
    await expect.poll(() => said(page, 'song.playing')).toBe(1);
    await askEngine(page, 'fire decks.go 1');
    await expect.poll(() => said(page, 'decks.front')).toBe(1);
    await expect.poll(() => said(page, 'song.playing')).toBe(0);
});

test('a beat gives way to a song, in time and without a gap', async ({ page }) => {
    test.setTimeout(150_000);
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const refused = await page.evaluate(async () => {
        const { session } = (window as unknown as Core).__ojCore;
        const answer = await session.edit([
            'node clock ctl.transport bpm=120 autoplay=1',
            'node beat note.steps s1=36 s2=42 s3=38 s4=42 length=4 beats=0.5',
            'node kit audio.drums', 'wire beat.notes -> kit.notes',
            'node song audio.player',
            'node both audio.mix', 'unwire out.audio', 'wire kit.audio -> both.a', 'wire song.audio -> both.b', 'wire both.audio -> out.audio',
            'layout node clock place x=-900 y=-900', 'layout node beat place x=0 y=420', 'layout node kit place x=360 y=420', 'layout node song place x=360 y=0',
        ]);
        return answer.ok ? [] : answer.reasons;
    });
    expect(refused).toEqual([]);
    await page.locator('[data-core-song-input="song"]').setInputFiles({ name: 'Late_Light.wav', mimeType: 'audio/wav', buffer: madeSong(126, 60) });
    await touchPage(page);
    const patch = async () => (await askEngine(page, 'patch')).filter((line) => /wire|decks/.test(line)).sort().join('\n');
    const before = await patch();
    const deck = node(page, 'song').locator('.song-deck');
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);

    const silence = await longestSilence(page);
    // The button, pulled to eight bars: a little further than four, and back at it is nothing.
    const press = (await deck.locator('[data-player-press]').boundingBox())!;
    const wave = (await deck.locator('.song-deck__ahead').boundingBox())!;
    const [x, y] = [press.x + press.width / 2, press.y + press.height / 2];
    const at = (bars: number) => wave.x + (bars / 36) * wave.width;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(at(4), y, { steps: 4 });
    await expect(deck.locator('.song-deck__bring .is-chosen')).toHaveText('4');
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.up();
    expect(await patch()).toBe(before);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(at(9), y, { steps: 6 });
    await expect(deck.locator('.song-deck__bring .is-chosen')).toHaveText('8');
    await page.mouse.up();

    const rows = node(page, 'decks').locator('[data-deck-row]');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1).locator('.deck-rows__name').first()).toHaveText('Late Light');
    await expect(rows.nth(1)).toHaveAttribute('data-deck-state', 'waiting');
    await expect(rows.nth(1)).toHaveAttribute('data-deck-state', 'coming', { timeout: 30_000 });
    await expect(rows.nth(1)).toHaveAttribute('data-deck-state', 'front', { timeout: 40_000 });
    // It sounded all the way: no silence as long as from one hit of the beat to the next.
    expect(await silence()).toBeLessThan(0.25);

    await expect.poll(() => said(page, 'clock.bpm')).toBeCloseTo(126, 1);
    expect(await said(page, 'song.rate')).toBeCloseTo(126, 1);
    // The beat goes on, and only the song is heard.
    await askEngine(page, 'fire song.stop');
    await expect.poll(() => loudness(page)).toBeLessThan(0.0001);
    expect(await said(page, 'beat.at')).toBeGreaterThan(0);
    await expect.poll(silence).toBeGreaterThan(0.25);

    await page.keyboard.press('Control+z');
    await expect.poll(patch).toBe(before);
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
});
