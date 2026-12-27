import { describe, expect, it } from 'vitest';
import type { PhaseProfile } from '../../../e2e/perf/tracing';
import { compareE2eReports, formatE2eMarkdown, type E2eReportShape } from '../e2e-compare';

function phase(fps: number, p95Ms: number, longTaskTotalMs: number, layouts: number, styleRecalcs: number): PhaseProfile {
    return {
        durationMs: 2_000,
        frames: {
            marker: 'rAF',
            frameCount: 60,
            intervalCount: 59,
            fps,
            p50Ms: p95Ms / 2,
            p95Ms,
            p99Ms: p95Ms * 1.1,
            maxMs: p95Ms * 1.2,
            framesOver16ms: 10,
            framesOver50ms: 2,
            droppedFrames: 5,
            explicitDroppedFrameMarkers: 0,
        },
        browser: {
            jsHeapUsedMb: 50,
            jsHeapDeltaMb: 2,
            domNodes: 5_000,
            layoutCountDelta: layouts,
            recalcStyleCountDelta: styleRecalcs,
            scriptDurationMs: 200,
            layoutDurationMs: 20,
            longTasks: 3,
            longTaskTotalMs,
            longTaskMaxMs: longTaskTotalMs / 2,
        },
    };
}

describe('perf/e2e-compare', () => {
    it('compares browser phases, keystroke latencies, and agent calls cleanly', () => {
        const base: E2eReportShape = {
            canvas: {
                pan: phase(12, 200, 3_000, 20, 80),
                zoom: phase(4, 480, 14_000, 100, 130),
            },
            librarySearch: {
                keystrokes: [{ query: 'warm pad', totalMs: 1_500, p50Ms: 160, p95Ms: 400, maxMs: 400, resultRowsVisible: 26 }],
            },
            agentE2E: {
                calls: [
                    { tool: 'read_song', args: {}, ok: true, durationMs: 150, chars: 24_037, estTokens: 6_010, truncated: true },
                    { tool: 'find', args: { words: 'pad' }, ok: true, durationMs: 100, chars: 95, estTokens: 24, truncated: false },
                ],
            },
        };
        const cand: E2eReportShape = {
            canvas: {
                pan: phase(55, 22, 50, 2, 10),
                zoom: phase(3, 600, 18_000, 120, 160),
            },
            librarySearch: {
                keystrokes: [{ query: 'warm pad', totalMs: 200, p50Ms: 20, p95Ms: 35, maxMs: 35, resultRowsVisible: 26 }],
            },
            agentE2E: {
                calls: [
                    { tool: 'read_song', args: {}, ok: true, durationMs: 23, chars: 7_766, estTokens: 1_942, truncated: false },
                    { tool: 'find', args: { words: 'pad' }, ok: true, durationMs: 250, chars: 95, estTokens: 24, truncated: false },
                ],
            },
        };

        const diff = compareE2eReports(base, cand, 10);
        expect(diff.improved).toBe(3); // canvas.pan + library warm pad + agent read_song
        expect(diff.regressed).toBe(2); // canvas.zoom + agent find
        expect(diff.agentCalls).toHaveLength(2);
        expect(diff.agentCalls[0]!.status).toBe('improved');
        expect(diff.agentCalls[0]!.baseTruncated).toBe(true);
        expect(diff.agentCalls[0]!.candTruncated).toBe(false);
        expect(diff.agentCalls[1]!.status).toBe('regressed');

        const md = formatE2eMarkdown(diff);
        expect(md).toContain('Chrome CDP Browser E2E Comparison');
        expect(md).toContain('canvas.pan');
        expect(md).toContain('Keystroke-to-Paint Latency');
        expect(md).toContain('In-Browser Agent Tool Calls');
        expect(md).toContain('| `find` | 100→250 ms | +150.0% | 95→95 | false→false | REGRESSED |');
    });
});
