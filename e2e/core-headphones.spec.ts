import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';
import { expect, test } from './helpers/coreTest';
import { madeSong } from './helpers/madeSong';
import { hideTimeline } from './journeys/coreSupport';

/** "Cue": the chosen card is heard in the headphones, on an output of their own, and what the room hears stays as it was. */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterEach(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

/** The page on an engine that plays this patch, and what asks that engine. */
async function open(page: Page, lines: string[]): Promise<(words: string) => string> {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-headphones-'));
    const patch = join(dir, 'set.oj');
    writeFileSync(patch, `${lines.join('\n')}\n`);
    const door = () => (existsSync(`${patch}.ws`) ? readFileSync(`${patch}.ws`, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40'], {
        cwd: dir,
        stdio: 'ignore',
        env: { ...process.env, OJ_TEST_DEVICES: '1', OJ_ROUTES: join(dir, 'routes') },
    });
    await expect.poll(() => door().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = door().split(/\s+/) as [string, string];
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    return (words) => execFileSync(OJ!, ['tell', patch, words], { encoding: 'utf8' });
}

test('a card is heard in the headphones once they have an output', async ({ page }, testInfo) => {
    const asked = await open(page, ['node song audio.sine freq=220 level=0.5', 'node next audio.sine freq=330 level=0.5', 'node out audio.out', 'wire song.audio -> out.audio']);
    const next = page.locator('[data-canvas-node-root="next"]');
    await expect(next).toBeVisible({ timeout: 30_000 });

    const cue = async () => {
        await next.locator('.oj-node__header').click();
        await page.keyboard.press('Control+k');
        await page.keyboard.type('cue');
        await page.keyboard.press('Enter');
    };
    await cue();
    const phones = page.locator('[data-canvas-node-root="cue"]');
    await expect(phones).toContainText('Headphones');
    await expect.poll(() => asked('patch')).toContain('wire next.audio -> cue.audio');
    expect(asked('patch')).toContain('wire song.audio -> out.audio');
    // None of the outputs says that it is headphones, so none is taken: it may be the room's.
    await expect(phones).toContainText('Silent');
    await page.screenshot({ path: testInfo.outputPath('silent.png') });

    await phones.getByRole('combobox').click();
    await expect(page.getByRole('option', { name: 'Main output' })).toHaveCount(0);
    await page.getByRole('option', { name: 'null-44100' }).click();
    await expect.poll(() => asked('audio')).toMatch(/route cue device="null-44100" state=playing/);
    await expect(phones).not.toContainText('Silent');
    await page.screenshot({ path: testInfo.outputPath('playing.png') });

    // Once more takes it off the headphones.
    await cue();
    await expect.poll(() => asked('patch')).not.toContain('-> cue.audio');
});

test('the next song is listened to in time, and comes into the room from its start', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const asked = await open(page, [
        'node clock ctl.transport bpm=120 autoplay=1', 'node one audio.player start=1', 'node two audio.player start=1', 'node both audio.mix', 'node out audio.out',
        'wire one.audio -> both.a', 'wire two.audio -> both.b', 'wire both.audio -> out.audio',
    ]);
    const card = (id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
    const said = (ref: string) => Number(new RegExp(`value ${ref.replace('.', '\\.')} (\\S+)`).exec(asked(`watch ${ref}`))?.[1]);
    for (const id of ['one', 'two']) {
        await page.locator(`[data-core-song-input="${id}"]`).setInputFiles({ name: `${id}.wav`, mimeType: 'audio/wav', buffer: madeSong(120, 60, id === 'one' ? 1 : 2) });
        await expect(card(id).locator('.song-deck')).toHaveAttribute('data-player-state', 'ready', { timeout: 30_000 });
    }
    await hideTimeline(page);
    const listen = (id: string) => card(id).getByRole('button', { name: /headphones/ });
    await expect(listen('two')).toHaveCount(0);
    // The headphones come by themselves, and each song has a button for them then.
    await page.locator('.node-canvas').click({ position: { x: 100, y: 500 } });
    await page.keyboard.press('Control+k');
    await page.keyboard.type('cue');
    await page.keyboard.press('Enter');
    await expect(card('cue')).toBeVisible();
    await expect(listen('one')).toBeVisible();
    asked('audio route cue null-44100');
    const at = await listen('two').boundingBox();
    await listen('two').click();
    await expect(listen('two')).toHaveAttribute('aria-pressed', 'true');
    // The next press is where this one was.
    expect(await listen('two').boundingBox()).toEqual(at);
    await expect.poll(() => said('cue.rms_left')).toBeGreaterThan(0.01);
    expect(asked('patch')).toContain('wire two.ears -> cue.audio');
    // Nothing plays in the room, and the song stands at its start.
    expect([said('out.rms_left'), said('two.playing')]).toEqual([0, 0]);
    expect(said('two.position')).toBeLessThan(0.5);
    await page.screenshot({ path: testInfo.outputPath('listens.png'), clip: { x: 360, y: 50, width: 560, height: 310 } });

    // An undo takes it off them, and the next press is heard again.
    await page.keyboard.press('Control+z');
    await expect.poll(() => said('two.listening')).toBe(0);
    await listen('two').click();
    await expect.poll(() => said('two.listening')).toBe(1);

    // The other one in its place.
    await listen('one').click();
    await expect.poll(() => [said('one.listening'), said('two.listening')]).toEqual([1, 0]);
    await listen('one').click();
    await expect.poll(() => said('one.listening')).toBe(0);
    await expect.poll(() => said('cue.rms_left')).toBeLessThan(0.001);

    // Heard for a while, it comes in from its start and leaves the headphones.
    await listen('two').click();
    await expect.poll(() => said('two.listening')).toBe(1);
    await page.waitForTimeout(3000);
    await card('two').locator('[data-player-press]').click();
    await expect.poll(() => said('two.playing')).toBe(1);
    expect(said('two.position')).toBeLessThan(3);
    await expect.poll(() => said('two.listening')).toBe(0);
    await expect.poll(() => said('out.rms_left')).toBeGreaterThan(0.01);
});
