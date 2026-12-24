import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bring } from './helpers/bringSong';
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

/** Songs beside a Decks that has the first of them in front, all in time with a transport at the first one's tempo. */
async function set(page: Page, songs: Record<string, number>): Promise<void> {
    const [first, ...more] = Object.keys(songs);
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const edited = await page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), [
        `node clock ctl.transport bpm=${songs[first!]} autoplay=1`,
        `node ${first} audio.player start=2`, 'node decks audio.decks bars=1 start=2 first=2', 'unwire out.audio', `wire ${first}.audio -> decks.in2`,
        ...more.map((id) => `node ${id} audio.player`), ...more.map((_, i) => `node m${i} audio.mix`),
        ...more.flatMap((id, i) => [`wire ${i ? `m${i - 1}` : 'decks'}.audio -> m${i}.a`, `wire ${id}.audio -> m${i}.b`]), `wire m${more.length - 1}.audio -> out.audio`,
        'layout node clock place x=-900 y=-900', 'layout node decks place x=-900 y=-500',
        ...Object.keys(songs).map((id, i) => `layout node ${id} place x=${i * 400} y=300`),
    ]);
    expect(edited).toBe(true);
    for (const [id, bpm] of Object.entries(songs)) {
        await page.locator(`[data-core-song-input="${id}"]`).setInputFiles({ name: `${id}.wav`, mimeType: 'audio/wav', buffer: madeSong(bpm, 60, bpm - 176) });
        await expect(node(page, id).locator('.song-deck')).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    }
    await touchPage(page);
    await hideTimeline(page);
    await node(page, first!).locator('[data-player-press]').click();
    await expect.poll(() => said(page, `${first}.position`)).toBeGreaterThan(1);
}

test('a tempo set by hand stays at every Play, and the song on the Decks follows it', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), [
        'node clock ctl.transport autoplay=0', 'node song audio.player start=1', 'node decks audio.decks', 'unwire out.audio', 'wire song.audio -> decks.in1', 'wire decks.audio -> out.audio',
        'layout node clock place x=-900 y=-900', 'layout node decks place x=-900 y=-500', 'layout node song place x=0 y=300',
    ])).toBe(true);
    await page.locator('[data-core-song-input="song"]').setInputFiles({ name: 'song.wav', mimeType: 'audio/wav', buffer: madeSong(100, 60, 200) });
    const deck = node(page, 'song').locator('.song-deck');
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await touchPage(page);
    await hideTimeline(page);
    const press = node(page, 'song').locator('[data-player-press]');
    const tempo = async () => Number(/ bpm=(\S+)/.exec((await askEngine(page, 'transport')).join())?.[1]);
    const plays = async (bpm: number) => {
        await press.click();
        await expect(deck).toHaveAttribute('data-player-state', 'playing', { timeout: 15_000 });
        await expect.poll(() => said(page, 'song.position')).toBeGreaterThan(1);
        expect(await tempo()).toBeCloseTo(bpm, 1);
    };
    const stops = async () => {
        await page.keyboard.press('Space');
        await expect(deck).toHaveAttribute('data-player-state', 'ready');
        // The beat with it: Space began a song of its own here, and the next Play waited for its phrase.
        await expect.poll(async () => (await askEngine(page, 'transport')).join()).toMatch(/ (paused|stopped) /);
    };
    // The first song of a set in which nobody chose a tempo brings its own.
    await plays(100);
    await stops();

    await page.getByRole('button', { name: /^Tempo 100/ }).click();
    const field = page.getByRole('spinbutton', { name: 'Tempo in BPM' });
    await field.fill('120');
    await field.press('Enter');
    await expect.poll(tempo).toBe(120);
    await plays(120);
    await stops();
    await plays(120);
});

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

test.describe('a network that goes just after the page opened', () => {
    test.use({ serviceWorkers: 'block' });
    test('a song brought in meanwhile is ready once it is back', async ({ page }) => {
        let asked = 0;
        await page.route(/oj_web_files[^/]*\.wasm/, (route) => {
            asked++;
            return route.abort();
        });
        await page.goto('/');
        await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
        expect(await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit(['node song audio.player', 'unwire out.audio', 'wire song.audio -> out.audio']).then(({ ok }) => ok))).toBe(true);
        await page.locator('[data-core-song-input="song"]').setInputFiles({ name: 'Late_Light.wav', mimeType: 'audio/wav', buffer: madeSong(126, 20) });
        await touchPage(page);
        await expect.poll(() => asked).toBeGreaterThan(0);
        const deck = node(page, 'song').locator('.song-deck');
        await expect(deck).toBeVisible();
        await page.waitForTimeout(1_500);
        await expect(deck).not.toHaveAttribute('data-player-state', 'ready');
        // Waiting is not asking over and over.
        expect(asked).toBeLessThan(3);
        await page.unroute(/oj_web_files[^/]*\.wasm/);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 15_000 });
    });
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
    // Other Decks than those undone, which can still come back.
    const again = node(page, 'decks2').locator('[data-deck-row]');
    await expect(again.nth(1)).toHaveAttribute('data-deck-state', 'coming', { timeout: 30_000 });
    await expect.poll(() => said(page, 'clock.bpm'), { timeout: 30_000 }).toBeGreaterThan(120.5);
    await expect(again.nth(1)).toHaveAttribute('data-deck-state', 'coming');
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
    // Its row begins it too, though it is in front already.
    await row.locator('.deck-rows__press').click();
    await expect(deck).toHaveAttribute('data-player-state', 'playing');
    await press();
    await expect(deck).toHaveAttribute('data-player-state', 'ready');

    await editsSaved(page);
    await page.reload();
    await expect(deck).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    await expect(row).toHaveAttribute('data-deck-state', 'front');
    await expect(node(page, 'decks').locator('[data-deck-row="1"]')).toHaveAttribute('data-deck-state', 'resting');
});

test('undo after the next song brings the one before back where it would be by now, and redo the next one', async ({ page }) => {
    test.setTimeout(120_000);
    await set(page, { one: 176, two: 180 });
    const patch = async () => (await askEngine(page, 'patch')).filter((line) => /wire/.test(line)).sort().join('\n');
    const before = await patch();
    // Where the song is ahead of the beat: the same as long as it is not moved.
    const ahead = async () => {
        const [at, beat] = [await said(page, 'one.position'), await said(page, 'clock.position')];
        return beat - (at * 176) / 60;
    };
    const was = await ahead();

    const silence = await longestSilence(page);
    await bring(page, 'two');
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

test('a song called again while it is being put to rest is heard, however late the engine answers', async ({ page }) => {
    test.setTimeout(120_000);
    await set(page, { one: 176, two: 180 });
    // Before a song that nobody hears is stopped, the engine is asked where it is.
    await page.evaluate(() => {
        const { session } = (window as unknown as { __ojCore: { session: { watch(ref: string): Promise<unknown> } } }).__ojCore;
        const watch = session.watch.bind(session);
        const held = ((window as unknown as { __held: string[] }).__held = [] as string[]);
        session.watch = async (ref) => {
            const answer = await watch(ref);
            if (ref !== 'two.position') return answer;
            held.push(ref);
            await new Promise((resolve) => { setTimeout(resolve, 1000); });
            return answer;
        };
    });
    const asked = () => page.evaluate(() => (window as unknown as { __held: string[] }).__held.length);
    await bring(page, 'two');
    await expect.poll(() => said(page, 'decks.coming'), { timeout: 20_000 }).toBe(1);
    // Called off, it is put to rest.
    await node(page, 'two').locator('[data-player-press]').click();
    await expect.poll(() => said(page, 'decks.coming')).toBe(0);
    await expect.poll(asked).toBeGreaterThan(0);
    await node(page, 'two').locator('[data-player-press]').click();
    await expect.poll(() => said(page, 'decks.coming')).toBe(1);
    await expect.poll(() => said(page, 'decks.front'), { timeout: 20_000 }).toBe(1);
    expect(await said(page, 'two.playing')).toBe(1);
});

test('a song called again in the moment it is put to rest is heard, before the Decks says it was called', async ({ page }) => {
    test.setTimeout(120_000);
    await set(page, { one: 176, two: 180 });
    // The engine says where the song is just when it is called.
    await page.evaluate(() => {
        const { session } = (window as unknown as { __ojCore: { session: { watch(ref: string): Promise<unknown>; fire(ref: string, value?: number): Promise<unknown> } } }).__ojCore;
        const [watch, fire] = [session.watch.bind(session), session.fire.bind(session)];
        const held = ((window as unknown as { __held: (() => void)[] }).__held = [] as (() => void)[]);
        session.watch = async (ref) => {
            const answer = await watch(ref);
            if (ref === 'two.position') await new Promise<void>((resolve) => { held.push(resolve); });
            return answer;
        };
        // A stop that comes then reaches it in one block with the play that follows from what the Decks says.
        let [called, stop] = [false, false];
        session.fire = (ref, value) => {
            if (ref === 'two.stop' && called) {
                stop = true;
                return Promise.resolve({ ok: true, lines: [], reasons: [] });
            }
            if (ref === 'two.play' && stop) void fire('two.stop');
            const answer = fire(ref, value);
            if (ref === 'two.play' && held.length) called = true;
            if (ref === 'two.play') for (const answered of held.splice(0)) answered();
            return answer;
        };
    });
    const asked = () => page.evaluate(() => (window as unknown as { __held: unknown[] }).__held.length);
    await bring(page, 'two');
    await expect.poll(() => said(page, 'decks.coming'), { timeout: 20_000 }).toBe(1);
    await node(page, 'two').locator('[data-player-press]').click();
    await expect.poll(() => said(page, 'decks.coming')).toBe(0);
    await expect.poll(asked).toBeGreaterThan(0);
    await node(page, 'two').locator('[data-player-press]').click();
    await expect.poll(() => said(page, 'decks.front'), { timeout: 20_000 }).toBe(1);
    expect(await said(page, 'two.playing')).toBe(1);
});

test('Play after a Stop in the middle of a change does not begin the song that left meanwhile', async ({ page }) => {
    test.setTimeout(120_000);
    await set(page, { one: 176, two: 180 });
    await bring(page, 'two');
    await expect.poll(() => said(page, 'decks.coming'), { timeout: 20_000 }).toBe(1);
    await expect.poll(async () => [await said(page, 'one.playing'), await said(page, 'two.playing')], { timeout: 20_000, intervals: [50] }).toEqual([1, 1]);
    await page.keyboard.press('Space');
    await expect.poll(async () => [await said(page, 'one.playing'), await said(page, 'two.playing')]).toEqual([0, 0]);
    // The Decks ends the change by itself.
    await expect.poll(() => said(page, 'decks.front'), { timeout: 30_000 }).toBe(1);
    await page.waitForTimeout(500);
    await page.keyboard.press('Space');
    await expect.poll(() => said(page, 'two.playing'), { timeout: 15_000 }).toBe(1);
    await page.waitForTimeout(1500);
    expect(await said(page, 'one.playing')).toBe(0);
});

test('a song called, called off and taken back by an undo in one breath does not play on', async ({ page }) => {
    test.setTimeout(120_000);
    await set(page, { one: 176, two: 180 });
    const press = node(page, 'two').locator('[data-player-press]');
    await bring(page, 'two');
    await expect.poll(async () => (await said(page, 'decks.waiting')) || (await said(page, 'decks.coming')), { intervals: [20] }).toBe(1);
    await press.click();
    await expect.poll(async () => (await said(page, 'decks.waiting')) || (await said(page, 'decks.coming')), { intervals: [20] }).toBe(0);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await askEngine(page, 'patch')).some((line) => line.includes('two.audio -> decks'))).toBe(false);
    // Longer than a phrase, on which it would begin.
    await page.waitForTimeout(3000);
    expect(await said(page, 'two.playing')).toBe(0);
    expect(await said(page, 'decks.front')).toBe(2);
    expect(await said(page, 'one.playing')).toBe(1);
});

test('the song before comes back on its own beat on a page that hears late where the beat is', async ({ page }) => {
    test.setTimeout(120_000);
    await set(page, { one: 176, two: 180 });
    const ahead = async () => {
        const [at, beat] = [await said(page, 'one.position'), await said(page, 'clock.position')];
        return beat - (at * 176) / 60;
    };
    const was = await ahead();
    await bring(page, 'two');
    await expect.poll(() => said(page, 'decks.front'), { timeout: 20_000 }).toBe(1);
    await expect.poll(() => said(page, 'one.playing')).toBe(0);
    // It is asked before the middle of a beat, and heard after it, when the next one is the nearest.
    await page.evaluate(() => {
        const { session } = (window as unknown as { __ojCore: { session: { transport(what: string, node: string): Promise<{ lines: { rest: string }[] }> } } }).__ojCore;
        const transport = session.transport.bind(session);
        session.transport = async (what, node) => {
            let answer = await transport(what, node);
            if (what) return answer;
            const part = () => Number(/ position=(\S+)/.exec(answer.lines[0]!.rest)![1]) % 1;
            while (part() < 0.2 || part() > 0.36) answer = await transport(what, node);
            await new Promise((resolve) => { setTimeout(resolve, ((0.62 - part()) * 60_000) / 176); });
            return answer;
        };
    });
    await page.keyboard.press('Control+z');
    await expect.poll(() => said(page, 'decks.front')).toBe(2);
    expect(await said(page, 'one.playing')).toBe(1);
    expect(Math.abs((await ahead()) - was)).toBeLessThan(0.5);
});

test('undo and redo as fast as a hand goes leave the right song playing, and none where none played', async ({ page }) => {
    test.setTimeout(150_000);
    await set(page, { one: 176, two: 180, three: 172 });
    const now = async () => Promise.all(['decks.front', 'decks.coming', 'decks.waiting', 'one.playing', 'two.playing', 'three.playing'].map((ref) => said(page, ref)));
    /** It comes to this, whether a bar line fell between two presses or not, and stays so. */
    const arrives = async (all: number[], bpm: number) => {
        await page.waitForTimeout(600);
        for (const again of [1500, 0]) {
            await expect.poll(now, { timeout: 25_000 }).toEqual(all);
            await expect.poll(() => said(page, 'clock.bpm')).toBeCloseTo(bpm, 1);
            await page.waitForTimeout(again);
        }
    };
    await bring(page, 'two');
    await arrives([1, 0, 0, 0, 1, 0], 180);
    await bring(page, 'three');
    await arrives([3, 0, 0, 0, 0, 1], 172);

    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await arrives([2, 0, 0, 1, 0, 0], 176);

    await page.keyboard.press('Control+Shift+z');
    await arrives([1, 0, 0, 0, 1, 0], 180);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+Shift+z');
    await arrives([1, 0, 0, 0, 1, 0], 180);

    // The song was stopped by hand: nothing begins by itself.
    await node(page, 'two').locator('[data-player-press]').click();
    await expect.poll(now).toEqual([1, 0, 0, 0, 0, 0]);
    await page.keyboard.press('Control+z');
    await arrives([2, 0, 0, 0, 0, 0], 176);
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
