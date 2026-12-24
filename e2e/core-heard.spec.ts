import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { tone } from './helpers/shelf';
import { loudness, showCanvas } from './journeys/coreSupport';

/**
 * What was just heard, kept with one press: the last phrase on an empty pad,
 * which plays it, and the last bars as a loop that stands on the canvas,
 * from the mouse or from a trigger on the speaker
 * (`drawn/SamplePads.tsx`, `drawn/HeardStrip.tsx`). With a real mouse, on the
 * page's own engine.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean; reasons: string[] }>; request(line: string): Promise<{ ok: boolean; lines: { rest: string }[] }>; patch: { nodes: Map<string, { kind: string; sets: Map<string, string> }>; wires: Map<string, string> } } } };
const edit = (page: Page, ...lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok, reasons }) => (ok ? 'ok' : reasons.join())), lines);
const card = (page: Page, id: string) => page.locator(id === 'out' ? '.speaker-node' : `[data-canvas-node-root="${id}"]`);
const sets = (page: Page, id: string) => page.evaluate((id) => Object.fromEntries((window as unknown as Core).__ojCore.session.patch.nodes.get(id)?.sets ?? []), id);
const rate = (page: Page) => page.evaluate(() => (window as unknown as { __ojWebCore: { context: AudioContext } }).__ojWebCore.context.sampleRate);
const frames = (page: Page, blob: string) => page.evaluate(async (hash) => {
    // A WAV of 32-bit floats, two channels: 44 bytes and 8 a frame.
    const answer = await (window as unknown as Core).__ojCore.session.request(`fetch ${hash}`);
    return (Number(answer.lines[0]!.rest.split(' ')[1]) - 44) / 8;
}, blob.split(':')[1]!);

async function still(page: Page, id: string) {
    let last = NaN;
    await expect.poll(async () => { const x = (await card(page, id).boundingBox())?.x ?? NaN; const same = x === last; last = x; return same; }, { intervals: [150] }).toBe(true);
}

/** The player that was put on the canvas, once it is there. */
async function player(page: Page): Promise<string> {
    const find = () => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes].find(([, { kind }]) => kind === 'audio.player')?.[0] ?? '');
    await expect.poll(find).not.toBe('');
    return find();
}
const state = (page: Page, id: string) => card(page, id).locator('[data-player-state]');

test('the last phrase goes onto an empty pad with one press, and the pad plays it', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node pads audio.sampler', 'layout node pads place x=420 y=420')).toBe('ok');
    await showCanvas(page);
    await still(page, 'pads');
    const empty = card(page, 'pads').locator('[data-empty-pad]');
    await expect(empty).toBeVisible();

    // Play two notes on the synth, with the computer's keys.
    await card(page, 'keys').locator('[data-keys-mode], button').first().click().catch(() => {});
    await page.keyboard.press('2');
    for (const key of ['q', 'e']) {
        await page.keyboard.down(key);
        await page.waitForTimeout(250);
        await page.keyboard.up(key);
    }
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    // It shows what it would take.
    await expect(empty.locator('.pads__wave')).toHaveAttribute('d', /\d/);
    await empty.click();
    await expect.poll(async () => (await sets(page, 'pads')).zone1).toMatch(/^blob:[0-9a-f]{64}:Phrase\.wav$/);
    const { zone1, root1, pedal } = await sets(page, 'pads');
    expect([root1, pedal]).toEqual(['60', '1']);
    // From where the phrase begins to where it ends.
    const long = await frames(page, zone1!) / await rate(page);
    expect(long).toBeGreaterThan(0.4);
    expect(long).toBeLessThan(3);
    await expect(card(page, 'pads').locator('[data-pad="1"]')).toBeVisible();
    await expect(empty).toBeVisible();
    // It is not in the way of the keys: the pad itself is heard.
    expect(await edit(page, 'unwire out.audio', 'wire pads.audio -> out.audio')).toBe('ok');
    await card(page, 'pads').locator('[data-pad="1"]').click();
    await expect.poll(() => loudness(page), { intervals: [30] }).toBeGreaterThan(0.005);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
});

test('an empty pad with nothing to take opens the library, and a sound chosen there goes on it', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node pads audio.sampler', 'unwire out.audio', 'wire pads.audio -> out.audio', 'layout node pads place x=420 y=420')).toBe('ok');
    await showCanvas(page);
    await still(page, 'pads');
    const empty = card(page, 'pads').locator('[data-empty-pad]');
    const shelf = page.locator('[data-core-library]');
    // Nothing was heard yet. A double click opens it too, and so does a slow press: silence is not kept.
    await empty.dblclick();
    await expect(shelf).toBeVisible();
    await expect(empty).toHaveClass(/is-drop-target/);
    await page.keyboard.press('Escape');
    await expect(shelf).toHaveCount(0);
    await empty.click({ delay: 600 });
    await expect(shelf).toBeVisible();
    expect((await sets(page, 'pads')).zone1).toBeUndefined();

    await page.locator('[data-core-library-files]').setInputFiles({ name: 'Clap.wav', mimeType: 'audio/wav', buffer: tone(300, 0.3) });
    await shelf.getByRole('option', { name: /Clap/ }).dblclick();
    await expect.poll(async () => (await sets(page, 'pads')).zone1).toMatch(/^blob:[0-9a-f]{64}:Clap\.wav$/);
    await expect(shelf).toHaveCount(0);
    await card(page, 'pads').locator('[data-pad="1"]').click();
    await expect.poll(() => loudness(page), { intervals: [30] }).toBeGreaterThan(0.005);
});

test('a pad that waits for the library still takes what is played meanwhile', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node pads audio.sampler', 'layout node pads place x=420 y=420')).toBe('ok');
    await showCanvas(page);
    await still(page, 'pads');
    const empty = card(page, 'pads').locator('[data-empty-pad]');
    await empty.click();
    await expect(empty).toHaveClass(/is-drop-target/);
    const say = (line: string) => page.evaluate((line) => (window as unknown as Core).__ojCore.session.request(line).then(({ ok }) => ok), line);
    expect(await say('note keys on 60')).toBe(true);
    await expect.poll(() => loudness(page), { intervals: [30] }).toBeGreaterThan(0.005);
    expect(await say('note keys off 60')).toBe(true);
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    await expect(empty.locator('.pads__wave')).toHaveAttribute('d', /\d/);
    await empty.click();
    await expect.poll(async () => (await sets(page, 'pads')).zone1).toMatch(/^blob:[0-9a-f]{64}:Phrase\.wav$/);
    await expect(empty).not.toHaveClass(/is-drop-target/);
});

test('two bars of a beat stand on the canvas as a loop of exactly two bars', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'out')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node clock ctl.transport bpm=241 autoplay=0', 'node beat note.steps beats=1 s1=36 s2=38 s3=36 s4=38 s5=36 s6=38 s7=36 s8=38', 'node kit audio.drums', 'wire beat.notes -> kit.notes', 'unwire out.audio', 'wire kit.audio -> out.audio')).toBe('ok');
    await showCanvas(page);
    await still(page, 'out');
    // Nothing was heard yet: the speaker has nothing to show.
    const strip = card(page, 'out').locator('[data-heard]');
    await expect(strip).toBeHidden();
    // Any press wakes the page's sound.
    await card(page, 'out').getByText('Speaker').first().click();
    await page.evaluate(() => (window as unknown as Core).__ojCore.session.request('transport clock play'));
    await expect(strip).toBeVisible();
    await still(page, 'out');
    await expect.poll(async () => {
        const box = (await strip.boundingBox())!;
        // A bar and a half back from the last line, which is between now and a bar ago.
        await page.mouse.move(box.x + box.width * (1 - 2.05 / 9), box.y + box.height / 2);
        return strip.getAttribute('data-heard');
    }, { timeout: 20_000, intervals: [100] }).toBe('2');
    await page.mouse.down();
    await page.mouse.up();
    const id = await player(page);
    const { song, repeat, bpm, first } = await sets(page, id);
    expect(song).toMatch(/^blob:[0-9a-f]{64}:2_bars_241\.wav$/);
    expect([repeat, bpm, first]).toEqual(['1', '241', '0']);
    // Two bars of four beats at 241 a minute, to the frame of either line.
    const exact = (2 * 4 * 60 * await rate(page)) / 241;
    expect(Math.abs(await frames(page, song!) - exact)).toBeLessThan(1);
    await expect(card(page, id)).toBeVisible();
    // The beat plays on and would be doubled: the loop stands ready, and comes in when its button is pressed.
    await page.waitForTimeout(1500);
    await expect(state(page, id)).not.toHaveAttribute('data-player-state', /playing|waiting/);
    await card(page, id).locator('[data-player-press]').click();
    await expect(state(page, id)).toHaveAttribute('data-player-state', 'playing');
    // Its place on a Decks is a step, and the loop itself is one.
    await expect(card(page, 'decks')).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(card(page, 'decks')).toHaveCount(0);
    await expect(card(page, id)).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(card(page, id)).toHaveCount(0);
});

test('a trigger on the speaker keeps what was played by hand: bars go round at once, a phrase lands on a pad', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'out')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node clock ctl.transport bpm=180 autoplay=0', 'set out.bars 1')).toBe('ok');
    await showCanvas(page);
    await still(page, 'out');
    await card(page, 'out').getByText('Speaker').first().click();
    const ask = (line: string) => page.evaluate((line) => (window as unknown as Core).__ojCore.session.request(line), line);
    const play = async () => {
        for (const key of [60, 64]) {
            await ask(`note keys on ${key} 0.9`);
            await page.waitForTimeout(200);
            await ask(`note keys off ${key}`);
        }
    };
    await ask('transport clock play');
    await page.waitForTimeout(1500);
    await play();
    await page.waitForTimeout(1300);
    await ask('fire out.keep');
    const id = await player(page);
    expect((await sets(page, id)).song).toMatch(/:1_bar_180\.wav$/);
    await expect(state(page, id)).toHaveAttribute('data-player-state', 'playing');
    await page.keyboard.press('Control+z');
    await expect(card(page, id)).toHaveCount(0);

    expect(await edit(page, 'set out.bars 0')).toBe('ok');
    await play();
    await page.waitForTimeout(1200);
    await ask('fire out.keep');
    await expect.poll(() => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes.values()].find(({ kind }) => kind === 'audio.sampler')?.sets.get('zone1') ?? '')).toMatch(/:Phrase\.wav$/);
});

test('what was heard is kept on the shelf, let go there', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'out')).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    const shelf = page.locator('[data-core-library]');
    await page.getByRole('button', { name: 'Settings' }).hover();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(shelf).toBeVisible();
    await still(page, 'out');
    await card(page, 'out').getByText('Speaker').first().click();
    await page.evaluate(async () => {
        const { session } = (window as unknown as Core).__ojCore;
        await session.request('note keys on 60 0.9');
        await new Promise((done) => { setTimeout(done, 400); });
        await session.request('note keys off 60');
    });
    await page.waitForTimeout(1200);
    const strip = card(page, 'out').locator('[data-heard]');
    await expect(strip.locator('.heard__wave')).toHaveAttribute('d', /\d/);
    await strip.dragTo(shelf);
    await expect(shelf.getByText('Phrase', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes.values()].filter(({ kind }) => kind === 'audio.player' || kind === 'audio.sample').length)).toBe(0);
});

test('a beat played while nothing runs goes round at its own tempo, whole, and is not heard twice', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    await still(page, 'keys');
    await card(page, 'keys').locator('[data-keys-mode], button').first().click();
    // Two bars of quarters and eighths at 100 a minute, by the clock.
    const beat = 600;
    const begin = Date.now() + 200;
    for (const at of [0, 1, 1.5, 2, 3, 4, 5, 5.5, 6, 7]) {
        await page.waitForTimeout(Math.max(0, begin + at * beat - Date.now()));
        await page.keyboard.down('q');
        await page.waitForTimeout(80);
        await page.keyboard.up('q');
    }
    // Pressed twice, it is one loop.
    await page.keyboard.press('Alt+4');
    await page.keyboard.press('Alt+4');
    const id = await player(page);
    const { song, bpm } = await sets(page, id);
    expect(song).toMatch(/:2_bars_\d+\.wav$/);
    expect(Math.abs(Number(bpm) - 100)).toBeLessThan(3);
    expect(Math.abs(await frames(page, song!) - (8 * 60 * await rate(page)) / Number(bpm))).toBeLessThan(2);
    await expect(state(page, id)).toHaveAttribute('data-player-state', 'playing');
    const tempo = () => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes.values()].find(({ kind }) => kind === 'ctl.transport')?.sets.get('bpm') ?? '');
    await expect.poll(async () => Math.abs(Number(await tempo()) - Number(bpm))).toBeLessThan(0.01);
    // The loop plays it, and the song does not as well.
    await expect(page.getByTestId('ink').and(page.locator(':not(.is-looped)'))).toHaveCount(0);
    expect(await page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes.values()].filter(({ kind }) => kind === 'audio.player').length)).toBe(1);
    // One step back.
    await page.keyboard.press('Control+z');
    await expect(card(page, id)).toHaveCount(0);
    expect(await tempo()).not.toBe(bpm);
    // It is as it was played, for the song or another press.
    await page.evaluate(() => (window as unknown as Core).__ojCore.session.request('transport stop'));
    await expect(page.getByTestId('ink').and(page.locator('.is-looped'))).toHaveCount(0);
});
