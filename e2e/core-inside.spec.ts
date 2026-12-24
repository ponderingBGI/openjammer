import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * Going inside a node and out again (`src/components/Canvas/flight.ts`), on a
 * served patch with a group: through its window, back with Escape, turned
 * round half way, and in the hand with a pinch.
 */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterEach(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const ghost = (page: Page) => page.locator('[data-ghost]');

/** A patch of three nodes, two of them made a group by the engine, open in the page. */
async function openGroup(page: Page): Promise<void> {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-inside-'));
    const patch = join(dir, 'song.oj');
    writeFileSync(patch, 'node osc audio.sine\nnode amp audio.gain\nnode out audio.out\nwire osc.audio -> amp.audio\nwire amp.audio -> out.audio\n');
    writeFileSync(`${patch}.layout`, 'node osc place x=0 y=0\nnode amp place x=360 y=120\nnode out place x=720 y=0\n');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--muted'], { cwd: dir, stdio: 'ignore' });
    const door = () => (existsSync(`${patch}.ws`) ? readFileSync(`${patch}.ws`, 'utf8').trim() : '');
    await expect.poll(() => door().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = door().split(/\s+/) as [string, string];
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    await expect(card(page, 'amp')).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => (window as unknown as { __ojCore: { session: { request(line: string): Promise<{ ok: boolean }> } } }).__ojCore.session.request('group group.1 g osc amp'));
    await expect(card(page, 'g').locator('.porthole')).toBeVisible();
}

test('the window on a card is the way in, and Escape is the way back to the same card', async ({ page }) => {
    await openGroup(page);
    // The inside is in the window before anyone goes in.
    expect(await card(page, 'g').locator('.porthole__card').count()).toBeGreaterThanOrEqual(2);
    const before = (await card(page, 'g').locator('.oj-node').boundingBox())!;

    await card(page, 'g').locator('.porthole').click();
    // The inside is live at once, while the way there is still drawn.
    await expect(card(page, 'g/osc')).toHaveCount(1);
    await expect(card(page, 'out')).toHaveCount(0);
    await expect(ghost(page)).toHaveCount(0, { timeout: 5_000 });
    await expect(card(page, 'g/osc')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(card(page, 'out')).toHaveCount(1);
    await expect(ghost(page)).toHaveCount(0, { timeout: 5_000 });
    const after = (await card(page, 'g').locator('.oj-node').boundingBox())!;
    expect(Math.abs(after.x - before.x)).toBeLessThan(1);
    expect(Math.abs(after.y - before.y)).toBeLessThan(1);
});

test('turned round half way it comes back, and never leaves a picture behind', async ({ page }) => {
    await openGroup(page);
    await card(page, 'g').locator('.porthole').click();
    await expect(ghost(page)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(ghost(page)).toHaveCount(0, { timeout: 5_000 });
    await expect(card(page, 'g')).toBeVisible();
    await expect(card(page, 'g/osc')).toHaveCount(0);
    expect(await page.locator('.node-canvas-stage').evaluate((stage) => (stage as HTMLElement).style.clipPath)).toBe('');
});

test('a pinch into the card goes in, a pinch the other way comes out', async ({ page }) => {
    await openGroup(page);
    const box = (await card(page, 'g').locator('.porthole').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Control');
    for (let turn = 0; turn < 60 && (await card(page, 'g/osc').count()) === 0; turn++) await page.mouse.wheel(0, -12);
    for (let turn = 0; turn < 16; turn++) await page.mouse.wheel(0, -12);
    await expect(ghost(page)).toHaveCount(0, { timeout: 5_000 });
    await expect(card(page, 'g/osc')).toBeVisible();
    for (let turn = 0; turn < 80 && (await card(page, 'g').count()) === 0; turn++) await page.mouse.wheel(0, 12);
    for (let turn = 0; turn < 16; turn++) await page.mouse.wheel(0, 12);
    await page.keyboard.up('Control');
    await expect(ghost(page)).toHaveCount(0, { timeout: 5_000 });
    await expect(card(page, 'g')).toBeVisible();
});

test('a wheel turned slowly goes in and out too, a notch at a time', async ({ page }) => {
    await openGroup(page);
    const box = (await card(page, 'g').locator('.porthole').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Control');
    const turn = async (notch: number, there: string) => {
        for (let turned = 0; turned < 40 && (await card(page, there).count()) === 0; turned++) {
            await page.mouse.wheel(0, notch);
            // Longer than a hand rests on a trackpad.
            await page.waitForTimeout(250);
        }
        await expect(ghost(page)).toHaveCount(0, { timeout: 5_000 });
        await expect(card(page, there)).toBeVisible();
    };
    await turn(-120, 'g/osc');
    await turn(120, 'g');
    await page.keyboard.up('Control');
});

test('with reduced motion you are there at once', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openGroup(page);
    await card(page, 'g').locator('.porthole').click();
    await expect(card(page, 'g/osc')).toBeVisible();
    await expect(ghost(page)).toHaveCount(0);
});

test('a group that is taken away while you are inside leaves you on the patch', async ({ page }) => {
    await openGroup(page);
    await card(page, 'g').locator('.porthole').click();
    await expect(card(page, 'g/osc')).toBeVisible();
    await expect(ghost(page)).toHaveCount(0, { timeout: 5_000 });
    // Someone else plays on the same patch, and takes it out.
    await page.evaluate(() => (window as unknown as { __ojCore: { session: { request(line: string): Promise<{ ok: boolean }> } } }).__ojCore.session.request('del g'));
    await expect(card(page, 'out')).toBeVisible();
    await expect(card(page, 'g')).toHaveCount(0);
    await expect(ghost(page)).toHaveCount(0);
});
