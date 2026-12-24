import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';
import { expect, test } from './helpers/coreTest';

/** "Cue": the chosen card is heard in the headphones, on an output of their own, and what the room hears stays as it was. */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('a card is heard in the headphones once they have an output', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-headphones-'));
    const patch = join(dir, 'set.oj');
    writeFileSync(patch, 'node song audio.sine freq=220 level=0.5\nnode next audio.sine freq=330 level=0.5\nnode out audio.out\nwire song.audio -> out.audio\n');
    const asked = (words: string) => execFileSync(OJ!, ['tell', patch, words], { encoding: 'utf8' });
    const door = () => (existsSync(`${patch}.ws`) ? readFileSync(`${patch}.ws`, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40'], {
        cwd: dir,
        stdio: 'ignore',
        env: { ...process.env, OJ_TEST_DEVICES: '1', OJ_ROUTES: join(dir, 'routes') },
    });
    await expect.poll(() => door().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = door().split(/\s+/) as [string, string];
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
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
