import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCard } from './helpers/openCard';
import { expect, test } from './helpers/coreTest';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * An output device per speaker node (`audio route`): on a served patch the
 * speaker face lists the engine's outputs, a click goes to one of its own
 * while the mix stays on the main output, an unplugged device is a tinted
 * pill and plays again when it is back. The page's own engine has no devices
 * and the face shows no picker there. The engine's devices for tests stand in
 * for cards (`OJ_TEST_DEVICES`: `null-44100`, `null-plug`, ...).
 *
 * Screenshots go to `OJ_E2E_SHOTS` when it is set (at twice the pixels).
 */

const SHOTS = process.env.OJ_E2E_SHOTS;

/** For a screenshot: the engine's notes (an oj built without MIDI says so) out of the way, the whole patch in view. */
async function tidy(page: import('@playwright/test').Page): Promise<void> {
    await page.getByText('The engine says').evaluateAll((all) => {
        for (const note of all) {
            const box = note.closest('[role="alert"], [role="status"], [class*="toast"], [class*="callout"]') ?? note.parentElement?.parentElement;
            if (box instanceof HTMLElement) box.style.visibility = 'hidden';
        }
    });
}
const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');

test.use({ deviceScaleFactor: 2 });

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('a click plays on an output of its own, unplugged and back, the mix on the main output', async ({ page }) => {
    test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build -p oj`');
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-route-'));
    const patch = join(dir, 'cue.oj');
    const plug = join(dir, 'plugged');
    writeFileSync(plug, '');
    writeFileSync(
        patch,
        'node mix audio.sine freq=250 level=0.3\nnode main audio.out\nnode beep audio.sine freq=1000 level=0.3\nnode click audio.out\n' +
            'wire mix.audio -> main.audio\nwire beep.audio -> click.audio\n',
    );
    writeFileSync(`${patch}.layout`, 'node mix place x=0 y=0\nnode main place x=340 y=0\nnode beep place x=760 y=0\nnode click place x=1100 y=0\n');
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--muted'], {
        cwd: dir,
        stdio: 'ignore',
        env: { ...process.env, OJ_TEST_DEVICES: '1', OJ_ROUTES: join(dir, 'routes'), OJ_TEST_PLUG: plug },
    });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    const click = page.locator('[data-canvas-node-root="click"]');
    const main = page.locator('[data-canvas-node-root="main"]');
    const picker = click.getByRole('combobox', { name: 'click output device' });
    await openCard(page, 'click');
    await expect(picker).toBeEnabled({ timeout: 30_000 });
    await expect(picker).toContainText('Main output');
    await page.mouse.click(800, 700);
    await page.keyboard.press('Alt+0');
    await page.waitForTimeout(300);
    await openCard(page, 'click');

    // The engine's outputs, not the browser's: not the null device the mix plays on.
    await picker.click();
    const options = click.getByRole('option');
    await expect(options.first()).toHaveText('Main output');
    await expect(click.getByRole('option', { name: 'null-plug' })).toBeVisible();
    await expect(click.getByRole('option', { name: /^null$/ })).toHaveCount(0);
    if (SHOTS) await tidy(page);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'spk-picker-open.png') });
    await click.getByRole('option', { name: 'null-plug' }).click();
    await expect(picker).toContainText('null-plug');
    // Playing on its own: its delay, and no pill.
    await expect(click.locator('[data-core-route-state="playing"]')).toHaveText(/\d+ ms out/, { timeout: 15_000 });
    await openCard(page, 'main');
    await expect(main.getByRole('combobox', { name: 'main output device' })).toContainText('Main output');
    await openCard(page, 'click');
    if (SHOTS) await tidy(page);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'spk-routed.png') });
    if (SHOTS) await tidy(page);
    if (SHOTS) await click.locator('.speaker-node').screenshot({ path: join(SHOTS, 'spk-routed-node.png') });

    // Unplugged: a tinted pill, the choice kept; back: it plays again.
    rmSync(plug);
    const away = click.locator('[data-core-route-state="away"]');
    await expect(away).toHaveText('Unplugged', { timeout: 15_000 });
    await expect(picker).toContainText('null-plug');
    if (SHOTS) await tidy(page);
    if (SHOTS) await click.locator('.speaker-node').screenshot({ path: join(SHOTS, 'spk-unplugged-node.png') });
    if (SHOTS) await tidy(page);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'spk-unplugged.png') });
    writeFileSync(plug, '');
    await expect(click.locator('[data-core-route-state="playing"]')).toBeVisible({ timeout: 15_000 });
    await expect(away).toHaveCount(0);

    // Kept by the engine on this computer, never in the patch.
    expect(readFileSync(join(dir, 'routes'), 'utf8')).toMatch(/^click\tnull-plug\t/);
    expect(readFileSync(patch, 'utf8')).not.toContain('null-plug');

    // Back on the main output.
    await picker.click();
    await click.getByRole('option', { name: 'Main output' }).click();
    await expect(picker).toContainText('Main output');
    await expect(click.locator('[data-core-route-state]')).toHaveCount(0);
});

test('the page\'s own engine has no devices, and the speaker shows no picker', async ({ page }) => {
    test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto('/?core=web');
    const speaker = page.locator('.speaker-node').first();
    await expect(speaker).toBeVisible({ timeout: 60_000 });
    await openCard(page, 'out');
    await expect(speaker.getByRole('button', { name: /Mute speaker|Unmute speaker/ })).toBeVisible();
    await expect(speaker.getByRole('combobox')).toHaveCount(0);
    await expect(speaker.locator('[data-core-route-state]')).toHaveCount(0);
    if (SHOTS) await speaker.screenshot({ path: join(SHOTS, 'spk-page-node.png') });
});
