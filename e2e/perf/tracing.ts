import type { CDPSession, Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const PERF_BUDGETS = {
    coldOpenMs: {
        limit: 3_000,
        unit: 'ms',
        rationale: 'Doctrine J8 interaction target; roughly 2× the expected macro-runner baseline leaves cold-start headroom without hiding a doubled regression.',
    },
    scrollP95Ms: {
        limit: 16.7,
        unit: 'ms',
        rationale: 'One 60 Hz refresh interval: the full-page virtualization sweep should normally present every frame.',
    },
    zoomP95Ms: {
        limit: 33,
        unit: 'ms',
        rationale: 'Pointer-centred zoom may spend two 60 Hz frames rebuilding ruler/grid geometry, but not more.',
    },
    dragMaxMs: {
        limit: 50,
        unit: 'ms',
        rationale: 'A preview hitch longer than three 60 Hz frames is directly perceptible while holding a clip.',
    },
    playheadDroppedFrames: {
        limit: 0,
        unit: 'frames',
        rationale: 'A five-second rolling playhead is continuous work; any missed presentation marker is a useful Ring 3 finding.',
    },
} as const;

export interface TraceEvent {
    name?: string;
    ph?: string;
    pid?: number;
    tid?: number;
    ts?: number;
}

export interface FrameStats {
    marker: string;
    frameCount: number;
    intervalCount: number;
    fps: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    framesOver16ms: number;
    framesOver50ms: number;
    droppedFrames: number;
    explicitDroppedFrameMarkers: number;
}

export interface BrowserMetricsSnapshot {
    jsHeapUsedMb: number;
    jsHeapDeltaMb: number;
    domNodes: number;
    layoutCountDelta: number;
    recalcStyleCountDelta: number;
    scriptDurationMs: number;
    layoutDurationMs: number;
    longTasks: number;
    longTaskTotalMs: number;
    longTaskMaxMs: number;
    coreReprojects?: number;
    coreReprojectMs?: number;
    coreMaxReprojectMs?: number;
    coreHubLines?: number;
    coreHubFlushes?: number;
    coreHubFlushMs?: number;
}

export interface PhaseProfile {
    durationMs: number;
    frames: FrameStats;
    browser: BrowserMetricsSnapshot;
}

const TRACE_CATEGORIES = [
    'benchmark',
    'cc',
    'devtools.timeline',
    'disabled-by-default-devtools.timeline.frame',
    'toplevel',
    'viz',
].join(',');

const PRESENTATION_MARKERS = ['DrawFrame', 'BeginFrame', 'RequestMainThreadFrame'] as const;
const DROPPED_MARKERS = new Set(['DroppedFrame', 'FrameDropped', 'MissedFrame']);

const round = (value: number): number => Number(value.toFixed(3));

function percentile(sorted: readonly number[], fraction: number): number {
    if (!sorted.length) return 0;
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]!;
}

function frameStream(events: readonly TraceEvent[]): { marker: string; timestamps: number[] } {
    for (const marker of PRESENTATION_MARKERS) {
        const byThread = new Map<string, number[]>();
        for (const event of events) {
            if (event.name !== marker || typeof event.ts !== 'number') continue;
            const key = `${event.pid ?? 0}:${event.tid ?? 0}`;
            const stream = byThread.get(key) ?? [];
            stream.push(event.ts);
            byThread.set(key, stream);
        }
        const best = [...byThread.values()].sort((a, b) => b.length - a.length)[0];
        if (best && best.length > 1) return { marker, timestamps: [...new Set(best)].sort((a, b) => a - b) };
    }
    return { marker: 'none', timestamps: [] };
}

export function computeFrameStats(events: readonly TraceEvent[]): FrameStats {
    const { marker, timestamps } = frameStream(events);
    const intervals = timestamps.slice(1).map((timestamp, index) => (timestamp - timestamps[index]!) / 1_000).filter((value) => value > 0);
    const sorted = [...intervals].sort((a, b) => a - b);
    const totalMs = intervals.reduce((sum, interval) => sum + interval, 0);
    const fps = totalMs > 0 ? round((intervals.length * 1_000) / totalMs) : 0;
    const framesOver16ms = intervals.filter((interval) => interval > 16.67).length;
    const framesOver50ms = intervals.filter((interval) => interval > 50).length;
    const inferredDrops = intervals.reduce((total, interval) => total + Math.max(0, Math.round(interval / (1_000 / 60)) - 1), 0);
    const explicitDrops = events.filter((event) => event.name && DROPPED_MARKERS.has(event.name)).length;
    return {
        marker,
        frameCount: timestamps.length,
        intervalCount: intervals.length,
        fps,
        p50Ms: round(percentile(sorted, 0.5)),
        p95Ms: round(percentile(sorted, 0.95)),
        p99Ms: round(percentile(sorted, 0.99)),
        maxMs: round(sorted.at(-1) ?? 0),
        framesOver16ms,
        framesOver50ms,
        droppedFrames: Math.max(inferredDrops, explicitDrops),
        explicitDroppedFrameMarkers: explicitDrops,
    };
}

const LIGHT_TRACE_CATEGORIES = ['benchmark', 'cc', 'viz'];

async function readProtocolStream(session: CDPSession, handle: string): Promise<string> {
    const chunks: string[] = [];
    for (;;) {
        const chunk = (await session.send('IO.read', { handle, size: 4 * 1024 * 1024 })) as {
            data: string;
            base64Encoded?: boolean;
            eof?: boolean;
        };
        if (chunk.data) {
            chunks.push(chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString('utf8') : chunk.data);
        }
        if (chunk.eof) break;
    }
    await session.send('IO.close', { handle });
    return chunks.join('');
}

export async function traceFrames<T>(page: Page, tracePath: string, action: () => Promise<T>): Promise<{ result: T; stats: FrameStats }> {
    const session = await page.context().newCDPSession(page);
    await session.send('Tracing.start', {
        transferMode: 'ReturnAsStream',
        traceConfig: { recordMode: 'recordContinuously', includedCategories: TRACE_CATEGORIES.split(',') },
    });
    let result!: T;
    let actionError: unknown;
    try {
        result = await action();
    } catch (error) {
        actionError = error;
    }
    const complete = new Promise<string>((resolve) => session.once('Tracing.tracingComplete', (event) => resolve((event as { stream: string }).stream)));
    await session.send('Tracing.end');
    const raw = await readProtocolStream(session, await complete);
    await session.detach();
    await mkdir(dirname(tracePath), { recursive: true });
    await writeFile(tracePath, raw);
    if (actionError) throw actionError;
    const parsed = JSON.parse(raw) as { traceEvents?: TraceEvent[] } | TraceEvent[];
    const events = Array.isArray(parsed) ? parsed : parsed.traceEvents ?? [];
    return { result, stats: computeFrameStats(events) };
}

function metricMap(metrics: readonly { name: string; value: number }[]): Map<string, number> {
    return new Map(metrics.map((m) => [m.name, m.value]));
}

interface CoreCounters {
    reprojects: number;
    reprojectMs: number;
    maxReprojectMs: number;
    hubLines: number;
    hubFlushes: number;
    hubFlushMs: number;
}

function statsFromRafIntervals(intervals: readonly number[]): FrameStats {
    const valid = intervals.filter((v) => v > 0);
    const sorted = [...valid].sort((a, b) => a - b);
    const totalMs = valid.reduce((sum, v) => sum + v, 0);
    const fps = totalMs > 0 ? round((valid.length * 1_000) / totalMs) : 0;
    const framesOver16ms = valid.filter((v) => v > 16.67).length;
    const framesOver50ms = valid.filter((v) => v > 50).length;
    const droppedFrames = valid.reduce((total, v) => total + Math.max(0, Math.round(v / (1_000 / 60)) - 1), 0);
    return {
        marker: 'rAF',
        frameCount: valid.length + (valid.length > 0 ? 1 : 0),
        intervalCount: valid.length,
        fps,
        p50Ms: round(percentile(sorted, 0.5)),
        p95Ms: round(percentile(sorted, 0.95)),
        p99Ms: round(percentile(sorted, 0.99)),
        maxMs: round(sorted.at(-1) ?? 0),
        framesOver16ms,
        framesOver50ms,
        droppedFrames,
        explicitDroppedFrameMarkers: 0,
    };
}

/**
 * Full browser + CDP phase profiler: records presentation frame timings
 * (`p50/p95/p99/fps`, `>16.6ms` and `>50ms` frames), `PerformanceObserver('longtask')`
 * counts, CDP `Performance.getMetrics` (JS heap, DOM nodes, layout/recalc style counts,
 * script/layout CPU time), and `__ojCore` reproject/hub counters.
 *
 * Pass `options.recordTrace = true` to also capture and write a raw Chromium CDP trace
 * JSON file at `tracePath` (default `false` to avoid multi-megabyte trace-flush overhead).
 */
export async function profilePhase<T>(
    page: Page,
    tracePath: string,
    action: () => Promise<T>,
    options: { recordTrace?: boolean } = {},
): Promise<{ result: T; profile: PhaseProfile }> {
    const recordTrace = options.recordTrace ?? false;
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    const beforeCdp = metricMap(((await session.send('Performance.getMetrics')) as { metrics: Array<{ name: string; value: number }> }).metrics);

    await page.evaluate(() => {
        const w = window as unknown as {
            __ojPerfPhase?: {
                longTasks: number;
                longTaskTotalMs: number;
                longTaskMaxMs: number;
                rafIntervals: number[];
                rafActive: boolean;
                observer: PerformanceObserver | null;
                core0: CoreCounters | null;
            };
            __ojCore?: {
                stats?: { reprojects: number; reprojectMs: number; maxReprojectMs: number };
                hub?: { stats?: { lines: number; flushes: number; flushMs: number } };
            };
        };
        let observer: PerformanceObserver | null = null;
        const state = {
            longTasks: 0,
            longTaskTotalMs: 0,
            longTaskMaxMs: 0,
            rafIntervals: [] as number[],
            rafActive: true,
            observer: null as PerformanceObserver | null,
            core0: w.__ojCore?.stats
                ? {
                      reprojects: w.__ojCore.stats.reprojects,
                      reprojectMs: w.__ojCore.stats.reprojectMs,
                      maxReprojectMs: w.__ojCore.stats.maxReprojectMs,
                      hubLines: w.__ojCore.hub?.stats?.lines ?? 0,
                      hubFlushes: w.__ojCore.hub?.stats?.flushes ?? 0,
                      hubFlushMs: w.__ojCore.hub?.stats?.flushMs ?? 0,
                  }
                : null,
        };
        let lastRaf = 0;
        const tick = (now: number) => {
            if (!state.rafActive) return;
            if (lastRaf > 0) state.rafIntervals.push(now - lastRaf);
            lastRaf = now;
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        try {
            observer = new PerformanceObserver((list) => {
                for (const entry of list.getEntries()) {
                    state.longTasks++;
                    state.longTaskTotalMs += entry.duration;
                    if (entry.duration > state.longTaskMaxMs) state.longTaskMaxMs = entry.duration;
                }
            });
            observer.observe({ type: 'longtask', buffered: false });
            state.observer = observer;
        } catch {
            // Longtask observer unsupported on this browser build.
        }
        w.__ojPerfPhase = state;
    });

    if (recordTrace) {
        await session.send('Tracing.start', {
            transferMode: 'ReturnAsStream',
            traceConfig: { recordMode: 'recordContinuously', includedCategories: LIGHT_TRACE_CATEGORIES },
        });
    }

    const t0 = performance.now();
    let result!: T;
    let actionError: unknown;
    try {
        result = await action();
    } catch (error) {
        actionError = error;
    }
    const durationMs = round(performance.now() - t0);

    let rawTrace: string | null = null;
    if (recordTrace) {
        const complete = new Promise<string>((resolve) =>
            session.once('Tracing.tracingComplete', (event) => resolve((event as { stream: string }).stream)),
        );
        await session.send('Tracing.end');
        rawTrace = await readProtocolStream(session, await complete);
    }
    const afterCdp = metricMap(((await session.send('Performance.getMetrics')) as { metrics: Array<{ name: string; value: number }> }).metrics);
    await session.detach();

    const pageMetrics = await page.evaluate(() => {
        const w = window as unknown as {
            __ojPerfPhase?: {
                longTasks: number;
                longTaskTotalMs: number;
                longTaskMaxMs: number;
                rafIntervals: number[];
                rafActive: boolean;
                observer: PerformanceObserver | null;
                core0: CoreCounters | null;
            };
            __ojCore?: {
                stats?: { reprojects: number; reprojectMs: number; maxReprojectMs: number };
                hub?: { stats?: { lines: number; flushes: number; flushMs: number } };
            };
        };
        const state = w.__ojPerfPhase;
        if (state) state.rafActive = false;
        state?.observer?.disconnect();
        delete w.__ojPerfPhase;
        const core1 = w.__ojCore?.stats;
        const hub1 = w.__ojCore?.hub?.stats;
        const c0 = state?.core0;
        return {
            longTasks: state?.longTasks ?? 0,
            longTaskTotalMs: state?.longTaskTotalMs ?? 0,
            longTaskMaxMs: state?.longTaskMaxMs ?? 0,
            rafIntervals: state?.rafIntervals ?? [],
            core:
                c0 && core1
                    ? {
                          coreReprojects: core1.reprojects - c0.reprojects,
                          coreReprojectMs: core1.reprojectMs - c0.reprojectMs,
                          coreMaxReprojectMs: core1.maxReprojectMs,
                          coreHubLines: (hub1?.lines ?? 0) - c0.hubLines,
                          coreHubFlushes: (hub1?.flushes ?? 0) - c0.hubFlushes,
                          coreHubFlushMs: (hub1?.flushMs ?? 0) - c0.hubFlushMs,
                      }
                    : null,
        };
    }).catch(() => ({ longTasks: 0, longTaskTotalMs: 0, longTaskMaxMs: 0, rafIntervals: [] as number[], core: null }));

    if (rawTrace !== null) {
        await mkdir(dirname(tracePath), { recursive: true });
        await writeFile(tracePath, rawTrace);
    }
    if (actionError) throw actionError;

    let frames = statsFromRafIntervals(pageMetrics.rafIntervals);
    if (rawTrace !== null) {
        const parsed = JSON.parse(rawTrace) as { traceEvents?: TraceEvent[] } | TraceEvent[];
        const events = Array.isArray(parsed) ? parsed : parsed.traceEvents ?? [];
        const cdpFrames = computeFrameStats(events);
        if (cdpFrames.frameCount > 1) frames = cdpFrames;
    }

    const heapBefore = (beforeCdp.get('JSHeapUsedSize') ?? 0) / (1024 * 1024);
    const heapAfter = (afterCdp.get('JSHeapUsedSize') ?? 0) / (1024 * 1024);
    const browser: BrowserMetricsSnapshot = {
        jsHeapUsedMb: round(heapAfter),
        jsHeapDeltaMb: round(heapAfter - heapBefore),
        domNodes: Math.round(afterCdp.get('Nodes') ?? 0),
        layoutCountDelta: Math.round((afterCdp.get('LayoutCount') ?? 0) - (beforeCdp.get('LayoutCount') ?? 0)),
        recalcStyleCountDelta: Math.round((afterCdp.get('RecalcStyleCount') ?? 0) - (beforeCdp.get('RecalcStyleCount') ?? 0)),
        scriptDurationMs: round(((afterCdp.get('ScriptDuration') ?? 0) - (beforeCdp.get('ScriptDuration') ?? 0)) * 1_000),
        layoutDurationMs: round(((afterCdp.get('LayoutDuration') ?? 0) - (beforeCdp.get('LayoutDuration') ?? 0)) * 1_000),
        longTasks: pageMetrics.longTasks,
        longTaskTotalMs: round(pageMetrics.longTaskTotalMs),
        longTaskMaxMs: round(pageMetrics.longTaskMaxMs),
        ...(pageMetrics.core
            ? {
                  coreReprojects: pageMetrics.core.coreReprojects,
                  coreReprojectMs: round(pageMetrics.core.coreReprojectMs),
                  coreMaxReprojectMs: round(pageMetrics.core.coreMaxReprojectMs),
                  coreHubLines: pageMetrics.core.coreHubLines,
                  coreHubFlushes: pageMetrics.core.coreHubFlushes,
                  coreHubFlushMs: round(pageMetrics.core.coreHubFlushMs),
              }
            : {}),
    };

    return { result, profile: { durationMs, frames, browser } };
}
