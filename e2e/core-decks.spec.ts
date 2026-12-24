import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { madeSong } from './helpers/madeSong';
import { askEngine, editsSaved, hideTimeline, loudness, touchPage } from './journeys/coreSupport';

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
    test.setTimeout(240_000);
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
    const pull = async (bars: number, back = false) => {
        const press = (await deck.locator('[data-player-press]').boundingBox())!;
        const wave = (await deck.locator('.song-deck__ahead').boundingBox())!;
        const [x, y] = [press.x + press.width / 2, press.y + press.height / 2];
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(wave.x + (bars / 36) * wave.width, y, { steps: 6 });
        await expect(deck.locator('.song-deck__bring .is-chosen')).toHaveText(back ? '4' : '8');
        if (back) await page.mouse.move(x, y, { steps: 4 });
        await page.mouse.up();
    };
    await pull(4, true);
    expect(await patch()).toBe(before);
    await pull(9);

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

    // Undo: the beat is back, alone, in the tempo it had.
    const alone = async () => {
        await page.keyboard.press('Control+z');
        await expect.poll(patch).toBe(before);
        await expect.poll(() => said(page, 'song.playing')).toBe(0);
        await expect.poll(() => said(page, 'clock.bpm')).toBeCloseTo(120, 1);
        await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
    };
    await alone();

    // Redo: the song is back in front, and heard from its next line on.
    await page.keyboard.press('Control+Shift+z');
    await expect(rows.nth(1)).toHaveAttribute('data-deck-state', 'front');
    await expect.poll(() => said(page, 'song.playing'), { timeout: 40_000 }).toBe(1);
    await alone();

    // Undo in the middle of a change, once it has moved the tempo.
    await pull(9);
    await expect(rows.nth(1)).toHaveAttribute('data-deck-state', 'coming', { timeout: 30_000 });
    await expect.poll(() => said(page, 'clock.bpm'), { timeout: 30_000 }).toBeGreaterThan(120.5);
    await expect(rows.nth(1)).toHaveAttribute('data-deck-state', 'coming');
    await alone();
    // Nothing of the change that was called off comes after it.
    await page.waitForTimeout(1500);
    expect([await said(page, 'song.playing'), await said(page, 'clock.bpm')]).toEqual([0, 120]);
});

test('the button of a song on a row brings the row in, both cards say so, and a reload begins with it', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const edited = await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit([
        'node clock ctl.transport bpm=180 autoplay=1',
        'node beat note.steps s1=36 s2=42 s3=38 s4=42 length=4 beats=0.5', 'node kit audio.drums', 'wire beat.notes -> kit.notes',
        'node song audio.player', 'node decks audio.decks bars=1 start=2',
        'wire kit.audio -> decks.in1', 'wire song.audio -> decks.in2', 'unwire out.audio', 'wire decks.audio -> out.audio',
        'layout node song place x=180 y=300', 'layout node decks place x=560 y=300',
    ]).then(({ ok }) => ok));
    expect(edited).toBe(true);
    await page.locator('[data-core-song-input="song"]').setInputFiles({ name: 'Late_Light.wav', mimeType: 'audio/wav', buffer: madeSong(176, 40) });
    await touchPage(page);
    await hideTimeline(page);
    const [deck, row] = [node(page, 'song').locator('.song-deck'), node(page, 'decks').locator('[data-deck-row="2"]')];
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    const press = () => node(page, 'song').locator('[data-player-press]').click();
    await press();
    await expect(deck).toHaveAttribute('data-player-state', 'playing');
    await expect(row).toHaveAttribute('data-deck-state', 'front');
    // What is brought in takes back nothing that a hand did, and is where the project begins.
    await expect.poll(async () => (await askEngine(page, 'patch')).find((line) => line.includes('audio.decks'))).toContain('first=2');
    await press();
    await expect(deck).toHaveAttribute('data-player-state', 'ready');
    await expect(row).toHaveAttribute('data-deck-state', 'front');

    await editsSaved(page);
    await page.reload();
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await expect(row).toHaveAttribute('data-deck-state', 'front');
    await expect(node(page, 'decks').locator('[data-deck-row="1"]')).toHaveAttribute('data-deck-state', 'resting');
});

test('undo after the next song brings the one before back where it would be by now, and redo the next one', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const edited = await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit([
        'node clock ctl.transport bpm=176 autoplay=1',
        'node one audio.player start=2', 'node two audio.player', 'node decks audio.decks bars=1 start=2 first=2',
        'node both audio.mix', 'unwire out.audio', 'wire one.audio -> decks.in2', 'wire decks.audio -> both.a', 'wire two.audio -> both.b', 'wire both.audio -> out.audio',
        'layout node clock place x=-900 y=-900', 'layout node one place x=0 y=300', 'layout node two place x=430 y=300', 'layout node decks place x=860 y=300',
    ]).then(({ ok }) => ok));
    expect(edited).toBe(true);
    const deck = (id: string) => node(page, id).locator('.song-deck');
    for (const [id, bpm] of [['one', 176], ['two', 180]] as const) {
        await page.locator(`[data-core-song-input="${id}"]`).setInputFiles({ name: `${id}.wav`, mimeType: 'audio/wav', buffer: madeSong(bpm, 60, bpm - 176) });
        await expect(deck(id)).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    }
    await touchPage(page);
    await hideTimeline(page);
    const patch = async () => (await askEngine(page, 'patch')).filter((line) => /wire/.test(line)).sort().join('\n');
    const before = await patch();
    await deck('one').locator('[data-player-press]').click();
    await expect.poll(() => said(page, 'one.position')).toBeGreaterThan(1);
    // Where the song is ahead of the beat: the same as long as it is not moved.
    const ahead = async () => {
        const [at, beat] = [await said(page, 'one.position'), await said(page, 'clock.position')];
        return beat - (at * 176) / 60;
    };
    const was = await ahead();

    const silence = await longestSilence(page);
    const press = (await deck('two').locator('[data-player-press]').boundingBox())!;
    const wave = (await deck('two').locator('.song-deck__ahead').boundingBox())!;
    await page.mouse.move(press.x + press.width / 2, press.y + press.height / 2);
    await page.mouse.down();
    await page.mouse.move(wave.x + (4 / 36) * wave.width, press.y + press.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => said(page, 'decks.front'), { timeout: 20_000 }).toBe(1);
    await expect.poll(() => said(page, 'one.playing')).toBe(0);
    await expect.poll(() => said(page, 'clock.bpm')).toBeCloseTo(180, 1);

    await page.keyboard.press('Control+z');
    await expect.poll(patch).toBe(before);
    await expect.poll(() => said(page, 'decks.front')).toBe(2);
    await expect.poll(() => said(page, 'two.playing')).toBe(0);
    expect(await said(page, 'one.playing')).toBe(1);
    await expect.poll(() => said(page, 'clock.bpm')).toBeCloseTo(176, 1);
    expect(Math.abs((await ahead()) - was)).toBeLessThan(0.2);
    expect(await silence()).toBeLessThan(0.25);

    // Taken back while it comes, the one before never stopped.
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => said(page, 'decks.coming'), { timeout: 20_000 }).toBe(1);
    await page.keyboard.press('Control+z');
    await expect.poll(() => said(page, 'two.playing')).toBe(0);
    await expect.poll(() => said(page, 'decks.coming')).toBe(0);
    expect([await said(page, 'decks.front'), await said(page, 'one.playing')]).toEqual([2, 1]);

    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => said(page, 'decks.front'), { timeout: 20_000 }).toBe(1);
    await expect.poll(() => said(page, 'two.playing')).toBe(1);
    await expect.poll(() => said(page, 'one.playing')).toBe(0);
    expect(await silence()).toBeLessThan(0.25);
});

test('a loop that was kept takes the place of what it was kept from, and what that was is a press away', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const edited = await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit([
        'node clock ctl.transport bpm=180 autoplay=1',
        'node beat note.steps s1=36 s2=42 s3=38 s4=42 length=4 beats=0.5', 'node kit audio.drums', 'wire beat.notes -> kit.notes',
        'node both audio.mix', 'unwire out.audio', 'wire synth.audio -> both.a', 'wire kit.audio -> both.b', 'wire both.audio -> out.audio', 'set out.bars 2',
    ]).then(({ ok }) => ok));
    expect(edited).toBe(true);
    await touchPage(page);
    await hideTimeline(page);
    await expect.poll(() => said(page, 'clock.position'), { timeout: 20_000 }).toBeGreaterThan(17);
    await askEngine(page, 'fire out.keep');
    const deck = node(page, 'player').locator('.song-deck');
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 20_000 });
    const silence = await longestSilence(page);
    await node(page, 'player').locator('[data-player-press]').click();
    const row = (n: number) => node(page, 'decks').locator(`[data-deck-row="${n}"]`);
    await expect(row(2)).toHaveAttribute('data-deck-state', 'front');
    await expect(deck).toHaveAttribute('data-player-state', 'playing');
    // The synth is played by hand and goes past the Decks.
    expect((await askEngine(page, 'patch')).filter((line) => /-> decks\.in/.test(line)).map((line) => line.replace(/^is /, ''))).toEqual(['wire kit.audio -> decks.in1', 'wire player.audio -> decks.in2']);
    expect(await said(page, 'decks.front')).toBe(2);
    await row(1).locator('.deck-rows__press').click();
    await expect(row(1)).toHaveAttribute('data-deck-state', 'front');
    await expect.poll(() => said(page, 'player.playing')).toBe(0);
    expect(await silence()).toBeLessThan(0.25);
});
