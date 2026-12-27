import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * The cost of live values on the core (`?core=1`): a 1,000-node patch served
 * by a real `oj serve --ws`, a hundred of its outputs watched by faces (ninety
 * meters and ten readouts), each reported by the engine at up to 30 Hz.
 *
 * The patch is `oj bench`'s own shape (a saw through four low-pass and gain
 * stages into a chain of mixers, ten nodes a voice), ninety voices of it, plus
 * an `audio.envelope` on every voice's mixer for a meter and ten LFOs that
 * swing each voice's last gain, so that every meter moves all the time: 1,000
 * nodes. Numbers are indicative for the host that ran them; the test asserts
 * only what must hold anywhere (values arrive, they are delivered at most once
 * a frame, and nothing throws), and attaches the measurements.
 */

const CORE = join(process.cwd(), 'core');
const OJ = [
    process.env.OJ_BIN ? resolve(process.env.OJ_BIN) : undefined,
    process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR, 'release/oj') : undefined,
    process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR, 'debug/oj') : undefined,
    join(CORE, 'target/release/oj'),
    join(CORE, 'target/debug/oj'),
].find((path): path is string => typeof path === 'string' && existsSync(path));

test.skip(!OJ, 'no oj binary: build it with `cd core && cargo build -p oj`');

const VOICES = 90;
const LFOS = 10;

/** `oj bench`'s patch (core/oj/src/main.rs `bench`), with a meter per voice and some LFOs. */
function benchPatch(): string {
    const lines: string[] = [];
    for (let v = 0; v < VOICES; v++) {
        lines.push(`node o${v} audio.saw freq=${55 + (v % 400)} level=0.05`);
        let last = `o${v}`;
        for (let s = 0; s < 4; s++) {
            lines.push(`node f${v}_${s} audio.lowpass cutoff=${400 + 300 * s}`, `node g${v}_${s} audio.gain gain=0.9`);
            lines.push(`wire ${last}.audio -> f${v}_${s}.audio`, `wire f${v}_${s}.audio -> g${v}_${s}.audio`);
            last = `g${v}_${s}`;
        }
        lines.push(`node m${v} audio.mix`, `wire ${last}.audio -> m${v}.a`);
        if (v > 0) lines.push(`wire m${v - 1}.audio -> m${v}.b`);
        lines.push(`node e${v} audio.envelope`, `wire m${v}.audio -> e${v}.audio`);
    }
    for (let l = 0; l < LFOS; l++) lines.push(`node l${l} ctl.lfo rate=${0.5 + l}`);
    // Every voice's last gain swings with an LFO, so every meter moves all the time.
    for (let v = 0; v < VOICES; v++) lines.push(`wire l${v % LFOS}.value -> g${v}_3.gain`);
    return `${lines.join('\n')}\n`;
}

let dir = '';
let engine: ChildProcess | null = null;
let door = { address: '', word: '' };

test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'oj-perf-core-'));
    const patchFile = join(dir, 'bench.oj');
    writeFileSync(patchFile, benchPatch());
    engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], {
        cwd: dir,
        stdio: 'ignore',
        env: { ...process.env, OJ_HOME: process.env.OJ_HOME ?? CORE, OJ_TRUST: process.env.OJ_TRUST ?? 'open' },
    });
    const read = () => (existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '');
    await expect.poll(() => read().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = read().split(/\s+/) as [string, string];
    door = { address: url.replace(/^ws:\/\//, ''), word };
});

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

interface Window5s {
    frames: number;
    fps: number;
    frameP50: number;
    frameP95: number;
    frameMax: number;
    longTasks: number;
    longTaskMs: number;
    hub: { lines: number; flushes: number; delivered: number; flushMs: number; maxFlushMs: number };
    reproject: { reprojects: number; reprojectMs: number; maxReprojectMs: number };
}

test('@perf a 1,000-node patch with a hundred outputs at 30 Hz', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const started = Date.now();
    const expectedNodes = VOICES * 11 + LFOS;
    await page.goto(`/?core=1&engine=${door.address}#${door.word}`);
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const w = window as unknown as { __ojCore?: { session: { patch: { nodes: Map<string, unknown> } } } };
                    const renderedCards = document.querySelectorAll('[data-canvas-node-root]').length;
                    return {
                        patchNodes: w.__ojCore?.session.patch.nodes.size ?? 0,
                        hasCards: renderedCards > 0,
                    };
                }),
            { timeout: 120_000 },
        )
        .toEqual({ patchNodes: expectedNodes, hasCards: true });
    const renderedCards = await page.locator('[data-canvas-node-root]').count();
    const coldMs = Date.now() - started;
    // Let the first watches and meters settle.
    await page.waitForTimeout(1500);

    /** Watch frames, long tasks and the core's own counters for a while, in the page. */
    const measure = (ms: number, during?: string) => page.evaluate(async ({ ms, during }) => {
        type Core = { hub: { stats: Window5s['hub'] }; stats: Window5s['reproject'] };
        const core = (window as unknown as { __ojCore: Core }).__ojCore;
        const hub0 = { ...core.hub.stats };
        const re0 = { ...core.stats };
        const gaps: number[] = [];
        let longTasks = 0;
        let longTaskMs = 0;
        const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
                longTasks++;
                longTaskMs += entry.duration;
            }
        });
        try {
            observer.observe({ type: 'longtask', buffered: false });
        } catch {
            // Not every engine reports long tasks.
        }
        if (during) {
            const slider = document.querySelector<HTMLElement>(during);
            slider?.focus();
            let n = 0;
            const press = () => {
                slider?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
                if (++n < 30) setTimeout(press, ms / 30);
            };
            press();
        }
        await new Promise<void>((resolve) => {
            let last = performance.now();
            const end = last + ms;
            const step = (now: number) => {
                gaps.push(now - last);
                last = now;
                if (now < end) requestAnimationFrame(step);
                else resolve();
            };
            requestAnimationFrame(step);
        });
        observer.disconnect();
        gaps.sort((a, b) => a - b);
        const at = (q: number) => gaps[Math.min(gaps.length - 1, Math.floor((gaps.length - 1) * q))] ?? 0;
        const hub = core.hub.stats;
        const re = core.stats;
        const round = (n: number) => Math.round(n * 100) / 100;
        return {
            frames: gaps.length,
            fps: round(gaps.length / (ms / 1000)),
            frameP50: round(at(0.5)),
            frameP95: round(at(0.95)),
            frameMax: round(at(1)),
            longTasks,
            longTaskMs: round(longTaskMs),
            hub: {
                lines: hub.lines - hub0.lines,
                flushes: hub.flushes - hub0.flushes,
                delivered: hub.delivered - hub0.delivered,
                flushMs: round(hub.flushMs - hub0.flushMs),
                maxFlushMs: round(hub.maxFlushMs),
            },
            reproject: {
                reprojects: re.reprojects - re0.reprojects,
                reprojectMs: round(re.reprojectMs - re0.reprojectMs),
                maxReprojectMs: round(re.maxReprojectMs),
            },
        } satisfies Window5s;
    }, { ms, during });

    const streaming = await measure(5000);
    const editing = await measure(5000, '[data-canvas-node-root="o0"] [role="slider"]');
    // The same canvas with nothing delivered: what 1,000 cards cost on their own.
    await page.evaluate(() => (window as unknown as { __ojCore: { hub: { detach(): void } } }).__ojCore.hub.detach());
    await page.waitForTimeout(500);
    const quiet = await measure(5000);
    const summary = { nodes: expectedNodes, renderedCards, watched: VOICES + LFOS, coldMs, streaming, editing, quiet };
    console.log(JSON.stringify(summary, null, 2));
    await testInfo.attach('core-values.json', { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });

    expect(streaming.hub.lines).toBeGreaterThan(0);
    // At most one delivery per frame, whatever the line rate.
    expect(streaming.hub.flushes).toBeLessThanOrEqual(streaming.frames + 1);
    expect(errors).toEqual([]);
});
