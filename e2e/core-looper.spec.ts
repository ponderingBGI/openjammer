import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { openCard } from './helpers/openCard';
import { clipCount, isRolling, loudness, showArrangement, showCanvas } from './journeys/coreSupport';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * A looper as it is played (`src/components/Nodes/drawn/LoopTape.tsx`): one
 * button that records round after round, a row for each layer, one button that
 * plays and stops, and Ctrl+Z for what went wrong. With a real mouse, on the
 * page's own engine, looping a tone that sounds by itself.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page) => page.locator('[data-canvas-node-root="loop"]');
const tape = (page: Page) => card(page).locator('.loop-tape');
const state = (page: Page, now: string) => expect(tape(page)).toHaveAttribute('data-looper-state', now, { timeout: 15_000 });
const edit = (page: Page, ...lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), lines);

async function withLooper(page: Page, dials = ''): Promise<void> {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node tone audio.sine freq=220', `node loop audio.looper dry=0 ${dials}`.trim(), 'wire tone.audio -> loop.audio', 'unwire out.audio', 'wire loop.audio -> out.audio', 'layout node loop place x=420 y=262')).toBe(true);
    await expect(card(page)).toBeVisible();
    await showCanvas(page);
    let last = NaN;
    await expect.poll(async () => { const { x } = (await card(page).boundingBox())!; const still = x === last; last = x; return still; }, { intervals: [150] }).toBe(true);
}

const layer = (page: Page, n: number) => page.locator(`[data-looper-layer="${n}"]`);

test('one button records round after round, and shows that it does, until it is pressed again', async ({ page }) => {
    await withLooper(page, 'length=1');
    const press = page.locator('[data-looper-press]');
    // The first press also wakes the page's sound.
    await press.click();
    await state(page, '2');
    await expect(tape(page)).toHaveClass(/is-recording/);
    await expect(press).toHaveAttribute('aria-pressed', 'true');
    // What comes in is drawn as it comes.
    // It grows along the loop as it goes.
    await expect.poll(async () => (await page.locator('.loop-tape__row.is-take path').getAttribute('d'))?.split('M').length ?? 0).toBeGreaterThan(8);
    // The loop is a second long: it goes on with a layer, and another.
    await state(page, '4');
    await expect(layer(page, 2)).toBeVisible({ timeout: 15_000 });
    await expect(tape(page)).toHaveClass(/is-recording/);
    await press.click();
    await state(page, '3');
    await expect(tape(page)).not.toHaveClass(/is-recording/);
    await expect(page.locator('.loop-tape__row.is-take')).toHaveCount(0);
});

test('a layer is silenced, taken away and brought back, and one button plays and stops', async ({ page }) => {
    await withLooper(page, 'length=0');
    const press = page.locator('[data-looper-press]');
    // With no length, the second press says how long the loop is.
    await press.click();
    await state(page, '2');
    await press.click();
    await state(page, '3');
    await expect(layer(page, 1)).toBeVisible();
    // The tone itself does not pass (dry is 0): what sounds is the loop.
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);

    await card(page).getByRole('button', { name: /Stop the loop/ }).click();
    await state(page, '5');
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    await card(page).getByRole('button', { name: /Play the loop/ }).click();
    await state(page, '3');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);

    const clear = card(page).getByRole('button', { name: 'loop: Clear' });
    await clear.click();
    await state(page, '0');
    await expect(layer(page, 1)).toHaveCount(0);
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    await page.keyboard.press('Control+z');
    await expect(layer(page, 1)).toBeVisible();
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
});

test('two quick presses of the one button stop the loop and leave no layer behind', async ({ page }) => {
    await withLooper(page, 'length=0');
    const press = page.locator('[data-looper-press]');
    await press.click();
    await state(page, '2');
    await page.waitForTimeout(1500);
    await press.click();
    await state(page, '3');
    // Past the half second in which one more press would stop it already.
    await page.waitForTimeout(700);
    await press.dblclick({ delay: 20 });
    await state(page, '5');
    await expect(layer(page, 1)).toBeVisible();
    await expect(layer(page, 2)).toHaveCount(0);
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
});

test('Space stops the loop with the song, and begins it again with the song', async ({ page }) => {
    await withLooper(page, 'length=1');
    expect(await edit(page, 'node clock ctl.transport autoplay=0 bpm=240')).toBe(true);
    const press = page.locator('[data-looper-press]');
    await press.click();
    await state(page, '2');
    await press.click();
    await state(page, '3');
    await page.keyboard.press('Space');
    await page.waitForTimeout(500);
    await state(page, '3');
    await page.keyboard.press('Space');
    await state(page, '6');
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    await page.keyboard.press('Space');
    await state(page, '3');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
});

test('Ctrl+Z calls off a take that is being recorded', async ({ page }) => {
    await withLooper(page, 'length=30');
    await page.locator('[data-looper-press]').click();
    await state(page, '2');
    await page.keyboard.press('Control+z');
    await state(page, '0');
    await expect(card(page)).toBeVisible();
});

test('an open looper keeps its tape near its top: only the sound and the pedal have sockets', async ({ page }) => {
    await withLooper(page);
    await openCard(page, 'loop');
    const socket = (port: string) => page.locator(`[data-node-id="loop"][data-port-id="${port}"]`);
    for (const port of ['press', 'length', 'wet', 'dry']) await expect(socket(port)).toHaveCount(1);
    for (const port of ['record', 'stop', 'undo', 'mute1', 'state']) await expect(socket(port)).toHaveCount(0);
});

/** The file each layer is kept as, by the patch. */
const files = (page: Page) => page.evaluate(() => {
    const { sets } = (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('loop')!;
    return [...sets].filter(([port]) => port.startsWith('layer')).map(([port, constant]) => `${port} ${constant.replace(/[0-9a-f]{64}/, '#')}`);
});

test('a loop is there again when the project is opened, silent until it or the song is played', async ({ page }) => {
    await withLooper(page, 'length=0');
    const press = page.locator('[data-looper-press]');
    await press.click();
    await state(page, '2');
    await page.waitForTimeout(700);
    await press.click();
    await state(page, '3');
    await expect.poll(() => files(page)).toEqual(['layer1 blob:#:loop-1.wav']);
    // Undo takes it away with its file, and redo brings both back.
    await page.keyboard.press('Control+z');
    await expect.poll(() => files(page)).toEqual([]);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => files(page)).toEqual(['layer1 blob:#:loop-1.wav']);
    await state(page, '3');
    const length = await card(page).locator('.loop-tape__length').textContent();
    // Written to the project's log.
    await page.waitForTimeout(1500);

    const reopen = async () => {
        await page.reload();
        await expect(card(page)).toBeVisible({ timeout: 30_000 });
        await showCanvas(page);
        await page.mouse.click(5, 300);
    };
    await reopen();
    await state(page, '5');
    await expect(card(page).locator('.loop-tape__length')).toHaveText(length!);
    // Drawn from its file: a tone, all the way along.
    await expect.poll(async () => (await layer(page, 1).locator('path').getAttribute('d'))?.split('M').length ?? 0).toBeGreaterThan(90);
    expect(await loudness(page)).toBeLessThan(0.001);
    await card(page).getByRole('button', { name: /Play the loop/ }).click();
    await state(page, '3');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    expect(await files(page)).toEqual(['layer1 blob:#:loop-1.wav']);

    // With a song in the project, a loop that played last waits for it.
    expect(await edit(page, 'node clock ctl.transport autoplay=0 bpm=240')).toBe(true);
    await page.waitForTimeout(1500);
    await reopen();
    await state(page, '6');
    await page.keyboard.press('Space');
    await state(page, '3');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    // Stopped by hand, it stays stopped.
    await card(page).getByRole('button', { name: /Stop the loop/ }).click();
    await state(page, '5');
    await page.waitForTimeout(1500);
    await reopen();
    await state(page, '5');
    await page.keyboard.press('Space');
    await page.waitForTimeout(800);
    await state(page, '5');
});

test('a layer is dragged onto the canvas as a sound, and a sound let go on an empty looper plays round', async ({ page }) => {
    await withLooper(page, 'length=0');
    const press = page.locator('[data-looper-press]');
    await press.click();
    await state(page, '2');
    await press.click();
    await state(page, '3');
    await expect(layer(page, 1).locator('.loop-tape__layer')).toHaveAttribute('draggable', 'true');
    const { x, y } = (await card(page).boundingBox())!;
    await layer(page, 1).locator('.loop-tape__layer').dragTo(page.locator('body'), { targetPosition: { x: x - 260, y: y + 40 } });
    const sample = page.locator('[data-core-live-panel="audio.sample"]');
    await expect(sample.locator('[data-sample-state="loaded"]')).toBeVisible();

    // A file, half a second of a tone, on a second looper.
    expect(await edit(page, 'node other audio.looper', 'layout node other place x=820 y=330')).toBe(true);
    const other = page.locator('[data-canvas-node-root="other"] .loop-tape');
    await expect(other).toBeVisible();
    const drop = await page.evaluateHandle(() => {
        const frames = 24_000;
        const bytes = new DataView(new ArrayBuffer(44 + frames * 2));
        const text = (at: number, words: string) => [...words].forEach((c, i) => bytes.setUint8(at + i, c.charCodeAt(0)));
        text(0, 'RIFF'); bytes.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt '); bytes.setUint32(16, 16, true);
        bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true); bytes.setUint32(24, 48_000, true); bytes.setUint32(28, 96_000, true);
        bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true); text(36, 'data'); bytes.setUint32(40, frames * 2, true);
        for (let i = 0; i < frames; i++) bytes.setInt16(44 + i * 2, Math.sin(i / 20) * 12_000, true);
        const data = new DataTransfer();
        data.items.add(new File([bytes.buffer], 'break.wav', { type: 'audio/wav' }));
        return data;
    });
    await other.dispatchEvent('dragover', { dataTransfer: drop });
    await expect(other).toHaveClass(/is-drop-target/);
    await other.dispatchEvent('drop', { dataTransfer: drop });
    await expect(other).toHaveAttribute('data-looper-state', '3', { timeout: 15_000 });
    await expect(other.locator('.loop-tape__length')).toHaveText('0.5s');
    // One step takes it away again.
    await page.keyboard.press('Control+z');
    await expect(other).toHaveAttribute('data-looper-state', '0');
});

test.describe('on the computer’s own engine', () => {
    test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build -p oj`');
    let dir = '';
    let engine: ChildProcess | null = null;
    const stop = async () => {
        const gone = engine && new Promise((resolve) => engine!.once('exit', resolve));
        engine?.kill();
        await gone;
        engine = null;
    };
    test.afterEach(async () => {
        await stop();
        rmSync(dir, { recursive: true, force: true });
    });

    test('a loop of two layers is there again when the engine is started again', async ({ page }) => {
        dir = mkdtempSync(join(tmpdir(), 'oj-e2e-looper-'));
        const patch = join(dir, 'song.oj');
        writeFileSync(patch, 'node tone audio.sine freq=220\nnode loop audio.looper dry=0 length=1\nnode out audio.out\nwire tone.audio -> loop.audio\nwire loop.audio -> out.audio\n');
        const open = async () => {
            rmSync(`${patch}.ws`, { force: true });
            engine = spawn(OJ!, ['serve', patch, '--device', 'null', '--ws', '127.0.0.1:0'], { cwd: dir, stdio: 'ignore' });
            const door = () => (existsSync(`${patch}.ws`) ? readFileSync(`${patch}.ws`, 'utf8').trim() : '');
            await expect.poll(() => door().includes(' '), { timeout: 60_000 }).toBe(true);
            const [url, word] = door().split(/\s+/) as [string, string];
            await page.goto('about:blank');
            await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
            await expect(card(page)).toBeVisible({ timeout: 30_000 });
            // The timeline comes a moment after the canvas, and only then can it be put away.
            await expect(page.locator('[data-surface-root="arrangement"]')).toBeAttached();
            await showCanvas(page);
        };
        await open();
        const press = page.locator('[data-looper-press]');
        await press.click();
        await expect(layer(page, 2)).toBeVisible({ timeout: 15_000 });
        await press.click();
        await state(page, '3');
        const kept = await page.locator('[data-looper-layer]').count();
        const named = Array.from({ length: kept }, (_, i) => `layer${i + 1} blob:#:loop-${i + 1}.wav`);
        await expect.poll(async () => (await files(page)).sort()).toEqual(named);

        await stop();
        await open();
        await state(page, '5');
        await expect(page.locator('[data-looper-layer]')).toHaveCount(kept);
        await expect(card(page).locator('.loop-tape__length')).toHaveText('1s');
        await card(page).getByRole('button', { name: /Play the loop/ }).click();
        await state(page, '3');
        expect((await files(page)).sort()).toEqual(named);
    });
});

test('what is played into the looper is heard from it alone: Play does not take it into the song too', async ({ page }) => {
    await withLooper(page);
    expect(await edit(page, 'unwire loop.audio', 'wire synth.audio -> loop.audio')).toBe(true);
    await keyboardOn(page);
    const press = page.locator('[data-looper-press]');
    const strike = async () => { await page.keyboard.down('z'); await page.waitForTimeout(150); await page.keyboard.up('z'); };
    await press.click();
    await state(page, '2');
    await strike();
    await press.click();
    await state(page, '3');
    await showArrangement(page);
    const ink = page.getByTestId('ink');
    await expect(ink).toBeVisible();
    await expect(ink).toHaveClass(/is-looped/);
    await page.keyboard.press('Space');
    await expect.poll(() => isRolling(page)).toBe(true);
    await expect(ink).toBeVisible();
    expect(await clipCount(page)).toBe(0);
    await page.keyboard.press('Space');
    await expect.poll(() => isRolling(page)).toBe(false);
    // Wanted in the song all the same, it is a press away.
    await page.keyboard.press('Enter');
    await expect.poll(() => clipCount(page)).toBe(1);
    await expect(ink).toHaveCount(0);
});
