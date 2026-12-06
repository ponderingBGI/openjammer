import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * Playing a served patch from the page: the keys of the computer and the
 * on-screen piano send `note` requests to a `keys.in` node, an `audio.poly`
 * sounds them on the null device, and the engine captures what its card took.
 *
 * It measures key-to-sound latency through the page: the frame the card was
 * playing when the key went down (from `time`, asked just before, and the
 * key's own timestamp) to the first frame of sound in the capture.
 */

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

test.skip(!OJ, 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

function firstChannel(path: string): Float32Array {
    const bytes = readFileSync(path);
    const channels = bytes.readUInt16LE(22);
    const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.length));
    const out = new Float32Array(Math.floor(samples.length / channels));
    for (let i = 0; i < out.length; i++) out[i] = samples[i * channels]!;
    return out;
}

const LATENCY_MS = 40;
const RATE = 48_000;

test('keys, the piano and a lost keyboard play and let go; key-to-sound latency is measured', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-play-'));
    const patch = join(dir, 'keys.oj');
    writeFileSync(
        patch,
        'node keys keys.in\nnode synth audio.poly attack=0.001 release=0.01 level=0.5\nnode out audio.out\n' +
            'wire keys.notes -> synth.notes\nwire synth.audio -> out.audio\n',
    );
    const capture = join(dir, 'played.wav');
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', String(LATENCY_MS), '--capture', capture], {
        cwd: dir,
        stdio: 'ignore',
    });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];

    // The key's own timestamp, taken before the page's keys handler takes the key.
    await page.addInitScript(() => {
        const w = window as unknown as { __keyDowns: number[] };
        w.__keyDowns = [];
        window.addEventListener('keydown', (event) => w.__keyDowns.push(event.timeStamp), true);
    });
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    const keysCard = page.locator('[data-canvas-node-root="keys"]');
    await expect(keysCard).toBeVisible({ timeout: 30_000 });
    await expect(keysCard.locator('[data-core-live-panel="keys.in"]')).toBeVisible();
    await expect(page.locator('[data-canvas-node-root="synth"] [data-core-live-panel="audio.poly"]')).toBeVisible();

    // Choose the keys node: the computer keys play it.
    await keysCard.getByText('Choose it to play').waitFor();
    await keysCard.locator('.oj-node__header, [data-node-header]').first().click();
    await expect(keysCard.getByText(/Keys play/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('keys.png') });

    // Twelve notes: for each, where the card is just before, then the key.
    const presses: Array<{ heard: number; at: number; key: number }> = [];
    const codes = ['z', 'x', 'c', 'v', 'b', 'n', 'm', 'q', 'w', 'e', 'r', 't'];
    for (const letter of codes) {
        const before = await page.evaluate(async () => {
            const core = (window as unknown as { __ojCore: { session: { time(): Promise<{ heard: number; rate: number } | null> } } }).__ojCore;
            const t0 = performance.now();
            const time = await core.session.time();
            const t1 = performance.now();
            return { heard: time!.heard, mid: (t0 + t1) / 2, rate: time!.rate };
        });
        await page.keyboard.down(letter);
        const at = await page.evaluate(() => (window as unknown as { __keyDowns: number[] }).__keyDowns.at(-1)!);
        // The frame the card played as the key went down.
        presses.push({ heard: before.heard + ((at - before.mid) * before.rate) / 1000, at, key: 0 });
        await expect.poll(() => page.locator('[data-core-key].is-active').count()).toBe(1);
        await page.waitForTimeout(120);
        await page.keyboard.up(letter);
        await expect.poll(() => page.locator('[data-core-key].is-active').count()).toBe(0);
        await page.waitForTimeout(180);
    }

    // The on-screen piano: a pointer on a key plays it until it lets go.
    const pianoKey = keysCard.locator('[data-core-key="60"]');
    await pianoKey.hover();
    await page.mouse.down();
    await expect(pianoKey).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(150);
    await page.mouse.up();
    await expect(pianoKey).toHaveAttribute('aria-pressed', 'false');
    await page.waitForTimeout(200);

    // A key held while the page loses the keyboard is let go.
    await page.keyboard.down('s');
    await expect.poll(() => page.locator('[data-core-key].is-active').count()).toBe(1);
    const blurredAt = await page.evaluate(async () => {
        const core = (window as unknown as { __ojCore: { session: { time(): Promise<{ heard: number } | null> } } }).__ojCore;
        const time = await core.session.time();
        window.dispatchEvent(new Event('blur'));
        return time!.heard;
    });
    await expect.poll(() => page.locator('[data-core-key].is-active').count()).toBe(0);
    await page.waitForTimeout(400);
    await page.keyboard.up('s');

    const gone = new Promise((resolve) => engine!.once('exit', resolve));
    execFileSync(OJ!, ['tell', patch, 'stop']);
    await gone;
    engine = null;

    const sound = firstChannel(capture);
    const onsetAfter = (frame: number) => {
        for (let i = Math.max(0, Math.floor(frame)); i < sound.length; i++) if (Math.abs(sound[i]!) > 1e-3) return i;
        return -1;
    };
    const latencies = presses.map((press) => (onsetAfter(press.heard - RATE * 0.005) - press.heard) / (RATE / 1000));
    const sorted = [...latencies].sort((a, b) => a - b);
    const mean = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    const report = `key-to-sound through the page, ${latencies.length} notes, --latency ${LATENCY_MS}: ` +
        `min ${sorted[0]!.toFixed(1)} ms, median ${sorted[Math.floor(sorted.length / 2)]!.toFixed(1)} ms, ` +
        `max ${sorted.at(-1)!.toFixed(1)} ms, mean ${mean.toFixed(1)} ms`;
    console.log(report, latencies.map((ms) => ms.toFixed(1)).join(" "));
    testInfo.annotations.push({ type: 'latency', description: report });
    // Every note is heard, one latency (and a page's few ms) after its key.
    for (const ms of latencies) {
        expect(ms).toBeGreaterThan(LATENCY_MS - 2);
        expect(ms).toBeLessThan(LATENCY_MS + 30);
    }

    // The held key was let go at the blur: silence well before the end.
    const lastLoud = (() => {
        for (let i = sound.length - 1; i >= 0; i--) if (Math.abs(sound[i]!) > 1e-3) return i;
        return -1;
    })();
    expect(lastLoud).toBeGreaterThan(blurredAt);
    expect(lastLoud).toBeLessThan(blurredAt + RATE * 0.15);
});
