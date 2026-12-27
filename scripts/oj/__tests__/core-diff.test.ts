import { describe, expect, test } from 'bun:test';
import { diffScorecards, extractMetrics, formatMarkdown, parseNonNegativeNumber } from '../../perf/core-diff';

const makeCoreReport = (overrides: { p99?: number; realtimeX?: number; allocs?: number } = {}) => ({
    schema: 'openjammer.perf.core.v1',
    scenarios: [
        {
            tracks: 100,
            active_tracks: 25,
            load: { patch_compile_ms: 4.5, song_from_patch_ms: 12.0, total_ms: 60.0 },
            blocks: [
                {
                    frames: 128,
                    p50_us: 300,
                    p99_us: overrides.p99 ?? 500,
                    max_us: 700,
                    budget_pct_mean: 15.0,
                    over_budget: 0,
                    audio_thread_allocs: overrides.allocs ?? 0,
                },
            ],
            hot_swap: { param_swap_ms: 2.0, add_node_swap_ms: 5.0 },
            song_edits: { single_note_total_ms: 1.5, batch_50_total_ms: 6.0 },
            offline_render: { realtime_x: overrides.realtimeX ?? 10.0, wall_ms: 200.0 },
            memory: { rss_mib: 120.0, hwm_mib: 130.0 },
        },
    ],
});

describe('core-diff', () => {
    test('classifies improvements and regressions respecting metric direction', () => {
        const before = makeCoreReport({ p99: 500, realtimeX: 10.0, allocs: 0 });
        const after = makeCoreReport({ p99: 250, realtimeX: 8.0, allocs: 2 });

        const diff = diffScorecards(before, after, 10);
        const byMetric = new Map(diff.deltas.map((d) => [d.metric, d]));

        expect(byMetric.get('block_128f.p99')?.status).toBe('improved');
        expect(byMetric.get('block_128f.p99')?.deltaPct).toBe(-50);

        // Higher-is-better metric dropping from 10x -> 8x is a regression
        expect(byMetric.get('offline_render.realtime_x')?.status).toBe('regressed');
        expect(byMetric.get('offline_render.realtime_x')?.deltaPct).toBe(-20);

        // Zero -> non-zero audio thread allocations is always a regression
        expect(byMetric.get('block_128f.allocs')?.status).toBe('regressed');
        expect(diff.improved).toBe(1);
        expect(diff.regressed).toBe(2);
    });

    test('extracts generic metrics schema and renders Markdown table', () => {
        const before = {
            schema: 'openjammer.perf.library.v1',
            metrics: [
                { scenario: '100k', metric: 'meanings.near_p50', unit: 'ms', direction: 'lower-is-better', value: 3600 },
            ],
        };
        const after = {
            schema: 'openjammer.perf.library.v1',
            metrics: [
                { scenario: '100k', metric: 'meanings.near_p50', unit: 'ms', direction: 'lower-is-better', value: 18 },
            ],
        };
        expect(extractMetrics(before).metrics).toHaveLength(1);
        const diff = diffScorecards(before, after, 5);
        expect(diff.improved).toBe(1);
        expect(diff.regressed).toBe(0);
        const md = formatMarkdown(diff);
        expect(md).toContain('IMPROVED');
        expect(md).toContain('meanings.near_p50');
    });

    test('preserves delta sign and classification for negative baseline metrics', () => {
        const before = {
            schema: 'openjammer.perf.soak.v1',
            metrics: [
                { scenario: 'soak_1000t', metric: 'rss_delta_mib', unit: 'MiB', direction: 'lower-is-better', value: -1 },
                { scenario: 'soak_1000t', metric: 'headroom_db', unit: 'dB', direction: 'higher-is-better', value: -6 },
            ],
        };
        const after = {
            schema: 'openjammer.perf.soak.v1',
            metrics: [
                { scenario: 'soak_1000t', metric: 'rss_delta_mib', unit: 'MiB', direction: 'lower-is-better', value: 10 },
                { scenario: 'soak_1000t', metric: 'headroom_db', unit: 'dB', direction: 'higher-is-better', value: -3 },
            ],
        };
        const diff = diffScorecards(before, after, 5);
        const byMetric = new Map(diff.deltas.map((d) => [d.metric, d]));

        // -1 -> +10 is +11 (+1100%) on lower-is-better => regressed
        expect(byMetric.get('rss_delta_mib')?.delta).toBe(11);
        expect(byMetric.get('rss_delta_mib')?.deltaPct).toBe(1100);
        expect(byMetric.get('rss_delta_mib')?.status).toBe('regressed');

        // -6 -> -3 is +3 (+50%) on higher-is-better => improved
        expect(byMetric.get('headroom_db')?.delta).toBe(3);
        expect(byMetric.get('headroom_db')?.deltaPct).toBe(50);
        expect(byMetric.get('headroom_db')?.status).toBe('improved');
    });

    test('validates non-negative threshold arguments', () => {
        expect(parseNonNegativeNumber('0', '--threshold-pct')).toBe(0);
        expect(parseNonNegativeNumber('12.5', '--fail-regression-pct')).toBe(12.5);
        expect(() => parseNonNegativeNumber('-1', '--threshold-pct')).toThrow();
        expect(() => parseNonNegativeNumber('abc', '--threshold-pct')).toThrow();
        expect(() => parseNonNegativeNumber(undefined, '--threshold-pct')).toThrow();
    });
});
