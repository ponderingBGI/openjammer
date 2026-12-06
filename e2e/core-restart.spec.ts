import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * The engine stops and is started again while the app is open on it
 * (`?core=1`): the page says it is reconnecting, says the engine turned its word
 * away, takes the new line from the `.ws` file, and is back on the patch.
 */

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

test.skip(!OJ, 'no oj binary: build it with `cd core && cargo build -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('the page follows the engine through a restart', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-restart-'));
    const patchFile = join(dir, 'wobble.oj');
    copyFileSync(join(CORE, 'examples/wobble.oj'), patchFile);
    const doorFile = `${patchFile}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    const serve = (address: string) => spawn(OJ!, ['serve', patchFile, '--ws', address], { cwd: dir, stdio: 'ignore' });

    engine = serve('127.0.0.1:0');
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];
    const address = url.replace(/^ws:\/\//, '');
    await page.goto(`/?core=1&engine=${address}#${word}`);
    await expect(page.locator('[data-canvas-node-root="osc"]')).toBeVisible({ timeout: 30_000 });
    const banner = page.getByRole('complementary', { name: 'Engine connection' });
    await expect(banner).toHaveCount(0);

    unlinkSync(doorFile);
    const gone = new Promise((resolve) => engine!.once('exit', resolve));
    engine.kill();
    await gone;
    await expect(banner).toContainText('Reconnecting to the engine');
    // The patch stays on screen while the engine is away.
    await expect(page.locator('[data-canvas-node-root="osc"]')).toBeVisible();

    engine = serve(address);
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    await expect(banner).toContainText('did not take this page’s word', { timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath('refused.png') });

    await page.getByLabel('New engine door').fill(readDoor());
    await page.getByRole('button', { name: 'Reconnect' }).click();
    await expect(banner).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('[data-canvas-node-root="lp"]')).toBeVisible();
    expect(new URL(page.url()).hash).toBe(`#${readDoor().split(/\s+/)[1]}`);
});
