import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { CORE, OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * Cropping a sample on a served patch: the kick's face draws its crop on the
 * waveform, dragging an edge writes the node's `start` or `end` into the
 * patch as one edit, the card tints its length as a pill and shows the
 * shorter length (no word over the trace, nothing over a handle), and
 * Ctrl+Z puts the whole sample back.
 */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('dragging the edges of a sample crops it, and undo puts it back', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-crop-'));
    const patch = join(dir, 'kick.oj');
    writeFileSync(patch, readFileSync(join(CORE, 'examples/kick.oj'), 'utf8'));
    cpSync(join(CORE, 'examples/kick.oj.blobs'), `${patch}.blobs`, { recursive: true });
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null'], { cwd: dir, stdio: 'ignore' });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];
    /** What the patch on disk sets an input of the kick to, read through its ops (`node`, `set`, `unset`), or undefined. */
    const kick = (port: string) => {
        let value: number | undefined;
        for (const line of readFileSync(patch, 'utf8').split('\n')) {
            const set = new RegExp(`^set kick\\.${port} (\\S+)`).exec(line) ?? (line.startsWith('node kick ') ? new RegExp(` ${port}=(\\S+)`).exec(line) : null);
            if (set) value = Number(set[1]);
            else if (line.startsWith('node kick ') || new RegExp(`^unset kick\\.${port}\\b`).test(line)) value = undefined;
        }
        return value;
    };

    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    const card = page.locator('[data-canvas-node-root="kick"]');
    await expect(card.locator('.sampler-clip')).toBeVisible({ timeout: 30_000 });
    const start = card.locator('[data-core-crop="start"]');
    const end = card.locator('[data-core-crop="end"]');
    await expect(end).toHaveAttribute('aria-valuenow', '1');
    await expect(card.locator('.oj-waveform-view__crop')).toHaveCount(0);
    await expect(card.locator('.sampler-clip')).not.toHaveClass(/core-sample__clip--cropped/);
    const whole = await card.locator('.oj-waveform-view__duration').innerText();
    /** Nothing covers a handle: down its whole bar, the topmost thing under its middle is the handle. */
    const uncovered = (handle: typeof start) => handle.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [0.04, 0.25, 0.5, 0.75, 0.96].every((f) => {
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height * f);
            return hit !== null && (hit === el || el.contains(hit));
        });
    });
    await expect.poll(() => uncovered(start)).toBe(true);
    await expect.poll(() => uncovered(end)).toBe(true);

    // Drag the end to the middle of the waveform: one edit, when it lets go.
    const box = (await card.locator('.core-crop').boundingBox())!;
    const at = (part: number) => box.x + box.width * part;
    const y = box.y + box.height / 2;
    await page.mouse.move(at(1), y);
    await page.mouse.down();
    await page.mouse.move(at(0.75), y, { steps: 4 });
    await page.mouse.move(at(0.5), y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => kick('end') ?? -1).toBeCloseTo(0.5, 1);
    // And the start, a quarter in.
    await page.mouse.move(at(0), y);
    await page.mouse.down();
    await page.mouse.move(at(0.25), y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => kick('start') ?? -1).toBeCloseTo(0.25, 1);
    await expect(start).toHaveAttribute('aria-valuetext', /^2[456]%$/);
    await expect(card.locator('.sampler-clip')).toHaveClass(/core-sample__clip--cropped/);
    await expect(card.locator('.oj-waveform-view__crop')).toHaveCount(0);
    await expect(card.locator('.oj-waveform-view__duration')).not.toHaveText(whole);
    await expect.poll(() => uncovered(start)).toBe(true);
    await expect.poll(() => uncovered(end)).toBe(true);
    await card.screenshot({ path: testInfo.outputPath('cropped.png') });

    // Undo twice: the whole sample again.
    await page.keyboard.press('Control+z');
    await expect.poll(() => kick('start') ?? 0).toBe(0);
    await expect(start).toHaveAttribute('aria-valuenow', '0');
    await expect.poll(() => uncovered(start)).toBe(true);
    await expect.poll(() => uncovered(end)).toBe(true);
    await page.keyboard.press('Control+z');
    await expect.poll(() => kick('end') ?? 1).toBe(1);
    await expect(end).toHaveAttribute('aria-valuenow', '1');
    await expect(card.locator('.oj-waveform-view__crop')).toHaveCount(0);
    await expect(card.locator('.sampler-clip')).not.toHaveClass(/core-sample__clip--cropped/);
    await expect.poll(() => uncovered(start)).toBe(true);
    await expect.poll(() => uncovered(end)).toBe(true);
});
