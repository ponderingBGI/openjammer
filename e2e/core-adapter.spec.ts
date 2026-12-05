import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { docFromLines } from '../src/core/protocol';

/**
 * The app on the new core (`?core=1`): it opens a patch that a real
 * `oj serve --ws` holds, shows its nodes with the existing faces, and what the
 * hand does on the canvas reaches the patch and layout files. Needs the `oj`
 * binary (`cd core && cargo build -p oj`); without it this file skips.
 */

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

test.skip(!OJ, 'no oj binary: build it with `cd core && cargo build -p oj`');

let dir = '';
let patchFile = '';
let engine: ChildProcess | null = null;
let door = { address: '', word: '' };

const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
// What a file BUILDS: the engine appends ops, so a line can be undone by a later one.
const built = (file: string) => docFromLines(read(file).split('\n'));

test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-core-'));
    patchFile = join(dir, 'wobble.oj');
    copyFileSync(join(CORE, 'examples/wobble.oj'), patchFile);
    engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: 'ignore' });
    await expect.poll(() => read(`${patchFile}.ws`).trim().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = read(`${patchFile}.ws`).trim().split(/\s+/) as [string, string];
    door = { address: url.replace(/^ws:\/\//, ''), word };
});

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('the canvas shows a served patch and edits reach its files', async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`/?core=1&engine=${door.address}#${door.word}`);

    const node = (id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
    for (const id of ['lfo', 'sweep', 'osc', 'lp', 'out']) await expect(node(id)).toBeVisible({ timeout: 30_000 });
    // The first run does not open over a served patch.
    await expect(page.getByRole('dialog', { name: /made music with a computer before/i })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('canvas.png') });

    // Turn the saw's level all the way up with the keyboard.
    const level = node('osc').getByRole('slider', { name: 'level' });
    await level.focus();
    await level.press('End');
    await expect.poll(() => built(patchFile).nodes.get('osc')?.sets.get('level')).toBe('1');

    // Drag the low-pass card by its head.
    const head = node('lp').locator('.oj-node__header');
    const box = (await head.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 5; step++) await page.mouse.move(box.x + 20 + step * 24, box.y + box.height / 2 + step * 16);
    await page.mouse.up();
    await expect.poll(() => built(`${patchFile}.layout`).nodes.get('lp')?.kind).toBe('place');
    // Every other node got its place written once, so the paper stays as it was seen.
    for (const id of ['lfo', 'sweep', 'osc', 'out']) expect(built(`${patchFile}.layout`).nodes.get(id)?.kind).toBe('place');
    const moved = (await node('lp').locator('.oj-node__header').boundingBox())!;
    expect(moved.x).toBeGreaterThan(box.x + 60);

    // Ctrl+Z puts the card back: the engine's own undo for the layout.
    await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
    await page.keyboard.press('Control+z');
    await expect.poll(() => built(`${patchFile}.layout`).nodes.has('lp')).toBe(false);
    expect(errors).toEqual([]);
});
