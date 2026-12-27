import { describe, expect, it } from 'vitest';
import { compareReports, formatMarkdownDiff, formatTerminalDiff, type ScaleBenchReport } from '../compare';

function report(sha: string, metrics: ScaleBenchReport['metrics']): ScaleBenchReport {
    return {
        schemaVersion: 1,
        generatedAt: '2026-12-27T00:00:00.000Z',
        gitSha: sha,
        gitBranch: 'canari',
        runtime: 'bun 1.5.0',
        cpuCount: 4,
        scaleMode: 'quick',
        metrics,
    };
}

describe('perf/compare', () => {
    it('classifies improvements, regressions, unchanged, added, and removed metrics', () => {
        const base = report('aaaa111', [
            { id: 'fast', suite: 'timeline', scale: '100t', label: 'normalize', samples: 5, p50Ms: 200, p95Ms: 240, p99Ms: 250, meanMs: 205, maxMs: 250 },
            { id: 'slow', suite: 'search', scale: '100k', label: 'near', samples: 5, p50Ms: 50, p95Ms: 60, p99Ms: 65, meanMs: 52, maxMs: 65 },
            { id: 'same', suite: 'graph', scale: '500n', label: 'project', samples: 5, p50Ms: 20, p95Ms: 22, p99Ms: 24, meanMs: 20.5, maxMs: 24 },
            { id: 'gone', suite: 'agent', scale: '100t', label: 'old', samples: 5, p50Ms: 10, p95Ms: 12, p99Ms: 13, meanMs: 10, maxMs: 13 },
        ]);
        const cand = report('bbbb222', [
            { id: 'fast', suite: 'timeline', scale: '100t', label: 'normalize', samples: 5, p50Ms: 40, p95Ms: 50, p99Ms: 55, meanMs: 42, maxMs: 55 },
            { id: 'slow', suite: 'search', scale: '100k', label: 'near', samples: 5, p50Ms: 60, p95Ms: 75, p99Ms: 80, meanMs: 62, maxMs: 80 },
            { id: 'same', suite: 'graph', scale: '500n', label: 'project', samples: 5, p50Ms: 20.4, p95Ms: 22.1, p99Ms: 24, meanMs: 20.6, maxMs: 24 },
            { id: 'added', suite: 'agent', scale: '1000t', label: 'look patch', samples: 5, p50Ms: 30, p95Ms: 35, p99Ms: 36, meanMs: 31, maxMs: 36, payloadChars: 120_000, estTokens: 30_000, truncated: true },
        ]);

        const summary = compareReports(base, cand, 5);
        expect(summary.improved).toBe(1);
        expect(summary.regressed).toBe(1);
        expect(summary.unchanged).toBe(1);
        expect(summary.added).toBe(1);
        expect(summary.removed).toBe(1);

        const fast = summary.deltas.find((d) => d.id === 'fast')!;
        expect(fast.status).toBe('improved');
        expect(fast.speedup).toBe(5);
        expect(fast.p50PctChange).toBe(-80);

        const md = formatMarkdownDiff(summary);
        expect(md).toContain('`aaaa111` → `bbbb222`');
        expect(md).toContain('5.00×');
        expect(md).toContain('Agent Payload Sizes');

        const term = formatTerminalDiff(summary);
        expect(term).toContain('[FAST]');
        expect(term).toContain('[SLOW]');
    });
});
