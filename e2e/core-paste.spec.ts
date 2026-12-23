import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { showCanvas } from './journeys/coreSupport';
import { CORE, OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/** On a served patch, Ctrl+C then Ctrl+V makes the copy where the pointer is. */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('a paste lands at the pointer', async ({ page }) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-paste-'));
    const patch = join(dir, 'wobble.oj');
    copyFileSync(join(CORE, 'examples/wobble.oj'), patch);
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: 'ignore' });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    const osc = page.locator('[data-canvas-node-root="osc"]');
    await expect(osc).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    const before = await page.locator('[data-canvas-node-root]').count();

    // Measure the node once the page has laid the patch out and its entrance
    // has finished: a box read while it still moves is not where it was seen.
    const oscBox = () => osc.locator('.oj-node').first().boundingBox();
    let settled = '';
    await expect
        .poll(async () => {
            const now = JSON.stringify(await oscBox());
            const still = now === settled;
            settled = now;
            return still;
        }, { intervals: [250] })
        .toBe(true);
    const oscBefore = await oscBox();
    await osc.locator('.oj-node__header').first().click();
    await page.keyboard.press('Control+c');
    await page.mouse.move(820, 520);
    await page.keyboard.press('Control+v');
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(before + 1);
    const copy = page.locator('[data-canvas-node-root^="osc"]:not([data-canvas-node-root="osc"])');
    const box = await copy.locator('.oj-node').first().boundingBox();
    expect(box).not.toBeNull();
    expect(Math.abs(box!.x - 820)).toBeLessThan(24);
    expect(Math.abs(box!.y - 520)).toBeLessThan(24);
    // The first place written keeps the rest of the paper where it was seen.
    const oscAfter = await oscBox();
    expect(Math.abs(oscAfter!.x - oscBefore!.x)).toBeLessThan(2);
    expect(Math.abs(oscAfter!.y - oscBefore!.y)).toBeLessThan(2);
});
