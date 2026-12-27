import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { loadCoreFixture, needsPageCore, playheadDisplay } from '../journeys/coreSupport';

/**
 * Live Browser AudioWorklet (`oj-web` WASM) Playback Dropout & Concurrency Stress Test.
 *
 * Runs whenever `public/core-web` is staged (`bun run build:core-web`); skips cleanly
 * otherwise. Boots the real in-browser WASM AudioWorklet, binds all 100 tracks of
 * `hundredTracks`, starts transport playback, and profiles two concurrent phases:
 *   1. Steady live playback (5 seconds)
 *   2. Concurrent timeline scroll + zoom while audio is playing
 *
 * Records playhead advancement, main-thread rAF FPS / p50 / p95 / p99 / >16.6ms /
 * >50ms frame intervals, `PerformanceObserver('longtask')`, and CDP
 * `Performance.getMetrics` (JS heap, DOM nodes, layouts, style recalcs), plus
 * `dropoutTelemetryAvailable` / `audioDropoutsDelta` (`null` when the session
 * exposes no real audio-thread dropout counter — never fabricated as `0`),
 * emitting JSON to `${OJ_PERF_RESULTS_DIR ?? 'perf-results'}/e2e-audioworklet-stats.json`.
 */

const RESULTS_DIR = process.env.OJ_PERF_RESULTS_DIR ?? 'perf-results';
const STATS_PATH = join(RESULTS_DIR, 'e2e-audioworklet-stats.json');

interface WorkletPhaseMetrics {
    durationMs: number;
    fps: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    framesOver16ms: number;
    framesOver50ms: number;
    longTasks: number;
    longTaskTotalMs: number;
    longTaskMaxMs: number;
    jsHeapUsedMb: number;
    domNodes: number;
    layoutCountDelta: number;
    recalcStyleCountDelta: number;
    playheadBefore: string;
    playheadAfter: string;
    dropoutTelemetryAvailable: boolean;
    audioDropoutsDelta: number | null;
}

const round = (n: number): number => Number(n.toFixed(2));

function percentile(sorted: readonly number[], fraction: number): number {
    if (!sorted.length) return 0;
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]!;
}

async function sampleAudioWorkletPhase(page: Page, action: () => Promise<void>): Promise<WorkletPhaseMetrics> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const beforeCdp = new Map(
        (((await cdp.send('Performance.getMetrics')) as { metrics: Array<{ name: string; value: number }> }).metrics).map((m) => [m.name, m.value]),
    );
    const playheadBefore = await playheadDisplay(page);

    const dropoutsBefore = await page.evaluate(() => {
        const w = window as unknown as { __ojCore?: { session?: { dropouts?: unknown } } };
        const value = w.__ojCore?.session?.dropouts;
        return typeof value === 'number' && Number.isFinite(value) ? value : null;
    });

    await page.evaluate(() => {
        const w = window as unknown as {
            __ojWorkletPhase?: {
                active: boolean;
                intervals: number[];
                longTasks: number;
                longTaskTotalMs: number;
                longTaskMaxMs: number;
                observer: PerformanceObserver | null;
            };
        };
        const state = {
            active: true,
            intervals: [] as number[],
            longTasks: 0,
            longTaskTotalMs: 0,
            longTaskMaxMs: 0,
            observer: null as PerformanceObserver | null,
        };
        let last = 0;
        const tick = (now: number) => {
            if (!state.active) return;
            if (last > 0) state.intervals.push(now - last);
            last = now;
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        try {
            const obs = new PerformanceObserver((list) => {
                for (const entry of list.getEntries()) {
                    state.longTasks++;
                    state.longTaskTotalMs += entry.duration;
                    if (entry.duration > state.longTaskMaxMs) state.longTaskMaxMs = entry.duration;
                }
            });
            obs.observe({ type: 'longtask', buffered: false });
            state.observer = obs;
        } catch {
            // Longtask observer unavailable.
        }
        w.__ojWorkletPhase = state;
    });

    const t0 = performance.now();
    await action();
    const durationMs = round(performance.now() - t0);

    const afterCdp = new Map(
        (((await cdp.send('Performance.getMetrics')) as { metrics: Array<{ name: string; value: number }> }).metrics).map((m) => [m.name, m.value]),
    );
    await cdp.detach();

    const playheadAfter = await playheadDisplay(page);
    const collected = await page.evaluate(() => {
        const w = window as unknown as {
            __ojWorkletPhase?: {
                active: boolean;
                intervals: number[];
                longTasks: number;
                longTaskTotalMs: number;
                longTaskMaxMs: number;
                observer: PerformanceObserver | null;
            };
            __ojCore?: { session?: { dropouts?: unknown } };
        };
        const st = w.__ojWorkletPhase;
        if (st) st.active = false;
        st?.observer?.disconnect();
        delete w.__ojWorkletPhase;
        const rawDropouts = w.__ojCore?.session?.dropouts;
        return {
            intervals: st?.intervals ?? [],
            longTasks: st?.longTasks ?? 0,
            longTaskTotalMs: st?.longTaskTotalMs ?? 0,
            longTaskMaxMs: st?.longTaskMaxMs ?? 0,
            dropoutsAfter: typeof rawDropouts === 'number' && Number.isFinite(rawDropouts) ? rawDropouts : null,
        };
    });

    const valid = collected.intervals.filter((v) => v > 0);
    const sorted = [...valid].sort((a, b) => a - b);
    const totalMs = valid.reduce((a, b) => a + b, 0);
    const dropoutTelemetryAvailable = dropoutsBefore !== null && collected.dropoutsAfter !== null;

    return {
        durationMs,
        fps: totalMs > 0 ? round((valid.length * 1_000) / totalMs) : 0,
        p50Ms: round(percentile(sorted, 0.5)),
        p95Ms: round(percentile(sorted, 0.95)),
        p99Ms: round(percentile(sorted, 0.99)),
        maxMs: round(sorted.at(-1) ?? 0),
        framesOver16ms: valid.filter((v) => v > 16.67).length,
        framesOver50ms: valid.filter((v) => v > 50).length,
        longTasks: collected.longTasks,
        longTaskTotalMs: round(collected.longTaskTotalMs),
        longTaskMaxMs: round(collected.longTaskMaxMs),
        jsHeapUsedMb: round((afterCdp.get('JSHeapUsedSize') ?? 0) / (1024 * 1024)),
        domNodes: Math.round(afterCdp.get('Nodes') ?? 0),
        layoutCountDelta: Math.round((afterCdp.get('LayoutCount') ?? 0) - (beforeCdp.get('LayoutCount') ?? 0)),
        recalcStyleCountDelta: Math.round((afterCdp.get('RecalcStyleCount') ?? 0) - (beforeCdp.get('RecalcStyleCount') ?? 0)),
        playheadBefore,
        playheadAfter,
        dropoutTelemetryAvailable,
        audioDropoutsDelta: dropoutTelemetryAvailable ? Math.max(0, collected.dropoutsAfter! - dropoutsBefore!) : null,
    };
}

needsPageCore();

test.describe('@perf AudioWorklet Live Playback & Concurrency Stress', () => {
    test('steady playback + concurrent timeline interaction on hundredTracks', async ({ page }, testInfo) => {
        test.setTimeout(180_000);
        const pageErrors: string[] = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        const tBoot = performance.now();
        await loadCoreFixture(page, 'hundredTracks', { bound: true, within: 45_000 });
        const bootAndBindMs = round(performance.now() - tBoot);

        const transport = page.getByRole('group', { name: 'Transport' });
        const parked = await playheadDisplay(page);
        await transport.getByRole('button', { name: 'Play', exact: true }).click();
        await expect(transport.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
        await expect.poll(() => playheadDisplay(page), { timeout: 10_000 }).not.toBe(parked);

        const steadyPlayback = await sampleAudioWorkletPhase(page, async () => {
            await page.waitForTimeout(5_000);
        });

        const interactiveWhilePlaying = await sampleAudioWorkletPhase(page, async () => {
            await page.locator('.arrangement-scroll').evaluate(async (el) => {
                const max = Math.max(0, el.scrollHeight - el.clientHeight);
                const started = performance.now();
                await new Promise<void>((resolve) => {
                    const step = (now: number) => {
                        const p = Math.min(1, (now - started) / 2_000);
                        el.scrollTop = max * p;
                        if (p < 1) requestAnimationFrame(step);
                        else requestAnimationFrame(() => resolve());
                    };
                    requestAnimationFrame(step);
                });
            });
            const box = await page.locator('.arrangement-scroll').boundingBox();
            if (box) {
                await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
                await page.keyboard.down('Control');
                for (let i = 0; i < 12; i++) {
                    await page.mouse.wheel(0, i < 6 ? -14 : 14);
                    await page.waitForTimeout(17);
                }
                await page.keyboard.up('Control');
            }
        });

        await transport.getByRole('button', { name: 'Stop', exact: true }).click();

        const report = {
            generatedAt: new Date().toISOString(),
            tracks: 100,
            bootAndBindMs,
            steadyPlayback,
            interactiveWhilePlaying,
            pageErrors,
        };
        await mkdir(dirname(STATS_PATH), { recursive: true });
        await writeFile(STATS_PATH, `${JSON.stringify(report, null, 2)}\n`);
        console.log('[E2E-WORKLET]', JSON.stringify(report));
        await testInfo.attach('e2e-audioworklet.json', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });

        expect(pageErrors).toEqual([]);
        expect(steadyPlayback.playheadAfter).not.toBe(steadyPlayback.playheadBefore);
        expect(interactiveWhilePlaying.playheadAfter).not.toBe(interactiveWhilePlaying.playheadBefore);
    });
});
