import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';

/**
 * The library is a shelf of sounds that are picked by ear
 * (`src/components/Library/CoreLibraryPanel.tsx`): heard without touching the
 * patch, put to use by Enter or by hand, taken off and brought back. On the
 * page's own engine, with a real mouse.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

/** A WAV of a tone that dies away. */
function tone(hz: number, seconds: number): Buffer {
    const rate = 48_000;
    const frames = Math.round(rate * seconds);
    const wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + frames * 2, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 20_000 * (1 - i / frames)), 44 + i * 2);
    return wav;
}
const FILES = [['Bass.wav', 80, 3], ['Lead one.wav', 440, 3], ['Pluck.wav', 880, 0.4]] as const;

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { kind: string; sets: Map<string, string> }>; wires: Map<string, string> } } }; heard?: () => number };
const row = (page: Page, name: string) => page.locator('[data-sound]', { hasText: name });
const patch = (page: Page) => page.evaluate(() => {
    const { nodes, wires } = (window as unknown as Core).__ojCore.session.patch;
    return { samples: [...nodes].filter(([, { kind }]) => kind === 'audio.sample').map(([id, { sets }]) => `${id} ${sets.get('sample')?.split(':')[2]}`), wires: [...wires].flat().join(' ') };
});
/** What the page itself plays, beside its engine. */
const heard = (page: Page) => page.evaluate(() => (window as unknown as Core).heard?.() ?? 0);

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        const connect = AudioNode.prototype.connect as (this: AudioNode, to: AudioNode) => AudioNode;
        AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode) {
            if (to instanceof AudioDestinationNode && this instanceof GainNode) {
                const look = new AnalyserNode(this.context);
                connect.call(this, look);
                const wave = new Float32Array(look.fftSize);
                (window as unknown as Core).heard = () => {
                    look.getFloatTimeDomainData(wave);
                    return Math.max(...wave.map(Math.abs));
                };
            }
            return connect.call(this, to);
        } as typeof AudioNode.prototype.connect;
    });
    await page.goto('/');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
    await expect(page.getByRole('region', { name: 'Library' })).toContainText('Drop sounds');
    await page.locator('[data-core-library-files]').setInputFiles(FILES.map(([name, hz, seconds]) => ({ name, mimeType: 'audio/wav', buffer: tone(hz, seconds) })));
    await expect(page.locator('[data-sound]')).toHaveCount(3);
    await expect(row(page, 'Bass')).toBeFocused();
});

test('sounds are heard on the shelf, and nothing else changes', async ({ page }) => {
    const before = await patch(page);
    await row(page, 'Lead one').click();
    await expect.poll(() => heard(page)).toBeGreaterThan(0.2);
    await row(page, 'Lead one').click();
    await expect.poll(() => heard(page)).toBeLessThan(0.001);
    await page.keyboard.press('ArrowUp');
    await expect(row(page, 'Bass')).toBeFocused();
    await expect.poll(() => heard(page)).toBeGreaterThan(0.2);
    expect(await patch(page)).toEqual(before);
    await expect(page.getByRole('button', { name: /^Undo/ })).toBeDisabled();
    // The letters are notes all the while, and Space is the song's.
    await keyboardOn(page);
    await page.keyboard.down('z');
    await expect(page.locator('[data-core-key][aria-pressed="true"]')).toHaveCount(1);
    await page.keyboard.up('z');

    // One that nothing uses is heard after a reload too.
    await page.reload();
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+b');
    await row(page, 'Lead one').click();
    await expect.poll(() => heard(page)).toBeGreaterThan(0.2);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: 'Library' })).toHaveCount(0);
    await expect.poll(() => heard(page)).toBeLessThan(0.001);
});

test('Enter and a drag put a sound to use, and one in use stays on the shelf', async ({ page }) => {
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await patch(page)).samples).toEqual(['sample Bass.wav']);
    await expect.poll(async () => (await patch(page)).wires).toContain('sample.audio');
    await page.keyboard.press('Delete');
    await expect(row(page, 'Bass')).toContainText('On Sample');

    await row(page, 'Pluck').dragTo(page.locator('[data-canvas-node-root="sample"] [data-sample-state]'));
    await expect.poll(async () => (await patch(page)).samples).toEqual(['sample Pluck.wav']);
    await row(page, 'Lead one').dragTo(page.locator('[data-surface-root="arrangement"]'), { targetPosition: { x: 500, y: 200 } });
    await expect(page.locator('.arrangement-clip')).toHaveCount(1);
});

test('a name and its tags are typed in one field, and Delete is undone', async ({ page }) => {
    await page.keyboard.press('F2');
    await page.keyboard.type('Deep bass #low');
    await page.keyboard.press('Enter');
    await expect(row(page, 'Deep bass')).toBeFocused();
    await page.getByRole('button', { name: 'low', exact: true }).click();
    await expect(page.locator('[data-sound]')).toHaveCount(1);
    await row(page, 'Deep bass').click();
    await page.keyboard.press('Delete');
    await expect(row(page, 'Deep bass')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(row(page, 'Deep bass')).toHaveCount(1);
});

test('Escape on the canvas closes the shelf, then the help panel, one a press', async ({ page }) => {
    await page.mouse.click(400, 440);
    await page.keyboard.press('Shift+?');
    const help = page.getByRole('complementary', { name: 'Explain' });
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-core-library]')).toHaveCount(0);
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);
});
