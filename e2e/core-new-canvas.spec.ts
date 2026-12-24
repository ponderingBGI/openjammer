import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { CORE, OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';
import { docFromLines } from '../src/core/protocol';

/**
 * "Empty the canvas" on a real engine: it is empty at once, without a
 * question, and one Ctrl+Z brings the patch back with its wires and values.
 * The page's own engine has New Project instead, so this is a served patch.
 */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build -p oj`');

let dir = '';
let patchFile = '';
let engine: ChildProcess | null = null;
let door = { address: '', word: '' };

const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
/** What the patch file builds, whatever the order of its lines. */
const patch = () => {
    const doc = docFromLines(read(patchFile).split('\n'));
    return {
        nodes: Object.fromEntries([...doc.nodes].map(([id, node]) => [id, [node.kind, Object.fromEntries(node.sets)]])),
        wires: Object.fromEntries(doc.wires),
    };
};

test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-new-canvas-'));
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

test('the canvas is emptied by its name, and Ctrl+Z brings all of it back', async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`/?core=1&engine=${door.address}#${door.word}`);
    const cards = page.locator('[data-canvas-node-root]');
    await expect(cards).toHaveCount(5, { timeout: 30_000 });
    const before = patch();
    await page.screenshot({ path: testInfo.outputPath('before.png') });

    await page.keyboard.press('Control+k');
    await page.keyboard.type('new canvas');
    await expect(page.getByRole('option', { selected: true })).toContainText('Empty the canvas');
    await page.keyboard.press('Enter');
    await expect(cards).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect.poll(patch).toEqual({ nodes: {}, wires: {} });
    await page.screenshot({ path: testInfo.outputPath('empty.png') });

    await page.keyboard.press('Control+z');
    await expect(cards).toHaveCount(5);
    await expect.poll(patch).toEqual(before);
    await page.screenshot({ path: testInfo.outputPath('back.png') });
    expect(errors).toEqual([]);
});
