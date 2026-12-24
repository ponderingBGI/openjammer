import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';
import { CORE, OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * Samples on a served patch. The kick example is served without its blob, so
 * its `audio.sample` node says the sample is missing; choosing the file on the
 * node supplies the bytes, the engine keeps them beside the patch and the kick
 * is heard. Then another file, a WAV of 16-bit samples made here, replaces it:
 * the input names its hash, as one step of undo.
 */

const KICK = 'e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c';

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A WAV of 16-bit samples: a short click of a tone. */
function toneWav(): Buffer {
    const rate = 48_000;
    const frames = rate / 10;
    const data = Buffer.alloc(frames * 2);
    for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 20_000 * (1 - i / frames)), i * 2);
    const head = Buffer.alloc(44);
    head.write('RIFF', 0);
    head.writeUInt32LE(36 + data.length, 4);
    head.write('WAVE', 8);
    head.write('fmt ', 12);
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20);
    head.writeUInt16LE(1, 22);
    head.writeUInt32LE(rate, 24);
    head.writeUInt32LE(rate * 2, 28);
    head.writeUInt16LE(2, 32);
    head.writeUInt16LE(16, 34);
    head.write('data', 36);
    head.writeUInt32LE(data.length, 40);
    return Buffer.concat([head, data]);
}

test('a missing sample is supplied from the node, and another file replaces it', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-samples-'));
    const patch = join(dir, 'kick.oj');
    writeFileSync(patch, readFileSync(join(CORE, 'examples/kick.oj'), 'utf8'));
    const capture = join(dir, 'kick.wav');
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--capture', capture], {
        cwd: dir,
        stdio: 'ignore',
        // No shared folder: the kick's bytes are nowhere.
        env: { ...process.env, OJ_BLOBS: '' },
    });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    const card = page.locator('[data-canvas-node-root="kick"]');
    const slot = card.locator('[data-sample-state]');
    await expect(slot).toHaveAttribute('data-sample-state', 'missing', { timeout: 30_000 });
    await expect(card.getByRole('note', { name: 'kick sample missing' })).toContainText('kick.wav');
    await expect(card.getByRole('button', { name: 'Supply kick.wav…' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('missing.png') });

    // Supply it: the same bytes, added in the library that opens for it.
    const kickFile = join(dir, 'kick-from-disk.wav');
    writeFileSync(kickFile, readFileSync(join(CORE, 'examples/kick.oj.blobs', KICK)));
    await card.getByRole('button', { name: 'Supply kick.wav…' }).click();
    await page.locator('[data-core-library-files]').setInputFiles(kickFile);
    await expect(slot).toHaveAttribute('data-sample-state', 'loaded', { timeout: 30_000 });
    await expect(card.locator('.sampler-clip')).toBeVisible();
    expect(readdirSync(`${patch}.blobs`)).toContain(KICK);
    // The same bytes: supplied, not an edit; the patch names them as before.
    expect(readFileSync(patch, 'utf8')).not.toContain('set kick.sample');
    await expect(card.locator('.sampler-clip')).toContainText('kick.wav');
    await page.screenshot({ path: testInfo.outputPath('supplied.png') });
    await page.waitForTimeout(1200);

    // Another file replaces it, from the opened card.
    const tone = toneWav();
    const toneHash = createHash('sha256').update(tone).digest('hex');
    const toneFile = join(dir, 'My Tone (1).wav');
    writeFileSync(toneFile, tone);
    await openCard(page, 'kick');
    await card.getByRole('button', { name: 'Replace kick.wav' }).click();
    await page.locator('[data-core-library-files]').setInputFiles(toneFile);
    await expect.poll(() => readFileSync(patch, 'utf8')).toContain(`blob:${toneHash}:My-Tone-1.wav`);
    await expect(slot).toHaveAttribute('data-sample-state', 'loaded');
    // The card has it from the first moment; the bytes follow.
    await expect.poll(() => readdirSync(`${patch}.blobs`)).toContain(toneHash);
    // One step of undo puts the kick back.
    await page.mouse.click(400, 20);
    await page.keyboard.press('Control+z');
    await expect.poll(() => readFileSync(patch, 'utf8')).not.toContain(toneHash);
    await expect(card.locator('.sampler-clip')).toContainText('kick.wav');

    const gone = new Promise((resolve) => engine!.once('exit', resolve));
    execFileSync(OJ!, ['tell', patch, 'stop']);
    await gone;
    engine = null;
    const bytes = readFileSync(capture);
    const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.length));
    const loud = samples.reduce((most, s) => Math.max(most, Math.abs(s)), 0);
    expect(loud).toBeGreaterThan(0.1);
});
