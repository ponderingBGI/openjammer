import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * Sound on a served patch: the engine plays on the null device, muted, and
 * captures what its card took. The transport pill's Start unmutes it and Hold
 * mutes it again, so the captured WAV is silent, then sounds, then is silent.
 */

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

test.skip(!OJ, 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Mono samples of the first channel of a 32-bit float WAV as `oj` writes it. */
function readWav(path: string): { channels: number; first: Float32Array } {
    const bytes = readFileSync(path);
    const channels = bytes.readUInt16LE(22);
    const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.length));
    const first = new Float32Array(Math.floor(samples.length / channels));
    for (let i = 0; i < first.length; i++) first[i] = samples[i * channels]!;
    return { channels, first };
}

function played(patch: string): number {
    const said = execFileSync(OJ!, ['tell', patch, 'audio'], { encoding: 'utf8' });
    return Number(/played=(\d+)/.exec(said)?.[1] ?? NaN);
}

test('Start unmutes the engine and the captured sound is heard; Hold silences it', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-sound-'));
    const patch = join(dir, 'tone.oj');
    writeFileSync(patch, 'node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n');
    const capture = join(dir, 'heard.wav');
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--capture', capture, '--muted'], {
        cwd: dir,
        stdio: 'ignore',
    });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    await expect(page.locator('[data-canvas-node-root="osc"]')).toBeVisible({ timeout: 30_000 });

    // Where the old engine's health dot was: the device, the rate, the latency.
    const chip = page.getByTestId('core-audio');
    await expect(chip).toContainText('Null device');
    await expect(chip).toContainText('48 kHz · 40 ms');
    await expect(chip).toHaveAttribute('data-state', 'idle');

    await page.waitForTimeout(400);
    const beforeStart = played(patch);
    await page.getByRole('button', { name: /^Start sound/ }).click();
    await expect(chip).toHaveAttribute('data-state', 'ok');
    await page.waitForTimeout(800);
    await page.screenshot({ path: testInfo.outputPath('playing.png') });
    const beforeHold = played(patch);
    await page.getByRole('button', { name: /^Hold all sound/ }).click();
    await expect(chip).toHaveAttribute('data-state', 'idle');
    await page.waitForTimeout(400);

    const gone = new Promise((resolve) => engine!.once('exit', resolve));
    execFileSync(OJ!, ['tell', patch, 'stop']);
    await gone;
    engine = null;

    const { first } = readWav(capture);
    const loud = (from: number, to: number) => first.subarray(from, to).reduce((most, s) => Math.max(most, Math.abs(s)), 0);
    // Silent until Start; the patch was already running (time went on).
    expect(beforeStart).toBeGreaterThan(9_600);
    expect(loud(0, beforeStart)).toBe(0);
    // Heard between Start and Hold. The press reaches the card one latency
    // and a page round trip later, so look in the middle of that stretch.
    const middle = Math.floor((beforeStart + beforeHold) / 2);
    expect(loud(middle - 4_800, middle + 4_800)).toBeGreaterThan(0.4);
    // Silent again at the end.
    expect(loud(first.length - 2_400, first.length)).toBe(0);
    testInfo.annotations.push({ type: 'frames', description: `start at ${beforeStart}, hold at ${beforeHold}, ${first.length} in all` });
});
