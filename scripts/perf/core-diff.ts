/**
 * Compare two JSON benchmark scorecards (before vs. after) and render a
 * Markdown delta table with optional regression-gate exit code.
 *
 * Supports:
 * - `openjammer.perf.core.v1` (from `core/oj/examples/bench_core.rs`)
 * - Any scorecard JSON with a flat `metrics` array (`{ scenario, metric, unit, direction?, value }`)
 *
 * Usage:
 *   bun scripts/perf/core-diff.ts <before.json> <after.json> \
 *     [--fail-regression-pct 15] [--json diff.json]
 */

import { readFileSync, writeFileSync } from 'node:fs';

export type Direction = 'lower-is-better' | 'higher-is-better';

export interface MetricEntry {
    scenario: string;
    metric: string;
    unit: string;
    direction: Direction;
    value: number;
}

export interface MetricDelta {
    scenario: string;
    metric: string;
    unit: string;
    direction: Direction;
    before: number;
    after: number;
    delta: number;
    deltaPct: number | null;
    status: 'improved' | 'regressed' | 'unchanged';
}

export interface DiffSummary {
    schema: string;
    thresholdPct: number;
    improved: number;
    regressed: number;
    unchanged: number;
    deltas: MetricDelta[];
}

interface CoreBlockMetric {
    frames: number;
    p50_us: number;
    p99_us: number;
    max_us: number;
    budget_pct_mean: number;
    over_budget: number;
    audio_thread_allocs: number;
}

interface CoreScenario {
    tracks: number;
    active_tracks?: number;
    load: {
        patch_compile_ms: number;
        song_from_patch_ms: number;
        total_ms: number;
    };
    blocks: CoreBlockMetric[];
    hot_swap: {
        param_swap_ms: number;
        add_node_swap_ms: number;
    };
    song_edits: {
        single_note_total_ms: number;
        batch_50_total_ms: number;
    };
    offline_render: {
        realtime_x: number;
        wall_ms: number;
    };
    memory?: {
        rss_mib?: number | null;
        hwm_mib?: number | null;
    };
}

interface GenericMetric {
    scenario: string;
    metric: string;
    unit: string;
    direction?: Direction;
    value: number;
}

/** Extract a flat, comparable list of metrics from a supported scorecard object. */
export function extractMetrics(raw: Record<string, unknown>): { schema: string; metrics: MetricEntry[] } {
    const schema = typeof raw.schema === 'string' ? raw.schema : 'unknown';

    if (schema === 'openjammer.perf.core.v1' && Array.isArray(raw.scenarios)) {
        const metrics: MetricEntry[] = [];
        for (const s of raw.scenarios as CoreScenario[]) {
            const label = `${s.tracks} tracks`;
            metrics.push(
                { scenario: label, metric: 'load.total', unit: 'ms', direction: 'lower-is-better', value: s.load.total_ms },
                { scenario: label, metric: 'load.patch_compile', unit: 'ms', direction: 'lower-is-better', value: s.load.patch_compile_ms },
                { scenario: label, metric: 'load.song_from_patch', unit: 'ms', direction: 'lower-is-better', value: s.load.song_from_patch_ms },
            );
            for (const b of s.blocks) {
                const tag = `block_${b.frames}f`;
                metrics.push(
                    { scenario: label, metric: `${tag}.p50`, unit: 'us', direction: 'lower-is-better', value: b.p50_us },
                    { scenario: label, metric: `${tag}.p99`, unit: 'us', direction: 'lower-is-better', value: b.p99_us },
                    { scenario: label, metric: `${tag}.budget_pct`, unit: '%', direction: 'lower-is-better', value: b.budget_pct_mean },
                    { scenario: label, metric: `${tag}.over_budget`, unit: 'blocks', direction: 'lower-is-better', value: b.over_budget },
                    { scenario: label, metric: `${tag}.allocs`, unit: 'calls', direction: 'lower-is-better', value: b.audio_thread_allocs },
                );
            }
            metrics.push(
                { scenario: label, metric: 'hot_swap.param', unit: 'ms', direction: 'lower-is-better', value: s.hot_swap.param_swap_ms },
                { scenario: label, metric: 'hot_swap.add_node', unit: 'ms', direction: 'lower-is-better', value: s.hot_swap.add_node_swap_ms },
                { scenario: label, metric: 'song_edit.1_note', unit: 'ms', direction: 'lower-is-better', value: s.song_edits.single_note_total_ms },
                { scenario: label, metric: 'song_edit.50_notes', unit: 'ms', direction: 'lower-is-better', value: s.song_edits.batch_50_total_ms },
                { scenario: label, metric: 'offline_render.realtime_x', unit: 'x', direction: 'higher-is-better', value: s.offline_render.realtime_x },
            );
            if (typeof s.memory?.rss_mib === 'number') {
                metrics.push({ scenario: label, metric: 'memory.rss', unit: 'MiB', direction: 'lower-is-better', value: s.memory.rss_mib });
            }
        }
        return { schema, metrics };
    }

    if (Array.isArray(raw.metrics)) {
        const metrics: MetricEntry[] = (raw.metrics as GenericMetric[]).map((m) => ({
            scenario: m.scenario,
            metric: m.metric,
            unit: m.unit,
            direction: m.direction ?? 'lower-is-better',
            value: m.value,
        }));
        return { schema, metrics };
    }

    throw new Error(`Unsupported scorecard schema: ${schema}`);
}

/** Compare two metric lists and classify improvements/regressions beyond `thresholdPct`. */
export function diffScorecards(
    beforeRaw: Record<string, unknown>,
    afterRaw: Record<string, unknown>,
    thresholdPct = 5,
): DiffSummary {
    const before = extractMetrics(beforeRaw);
    const after = extractMetrics(afterRaw);
    const afterMap = new Map<string, MetricEntry>();
    for (const entry of after.metrics) {
        afterMap.set(`${entry.scenario}\0${entry.metric}`, entry);
    }

    const deltas: MetricDelta[] = [];
    let improved = 0;
    let regressed = 0;
    let unchanged = 0;

    for (const b of before.metrics) {
        const a = afterMap.get(`${b.scenario}\0${b.metric}`);
        if (!a) continue;
        const delta = a.value - b.value;
        const deltaPct = b.value === 0 ? (a.value === 0 ? 0 : null) : (delta / Math.abs(b.value)) * 100;

        let status: MetricDelta['status'] = 'unchanged';
        if (b.value === 0 && a.value !== 0) {
            const worse = b.direction === 'lower-is-better' ? delta > 0 : delta < 0;
            status = worse ? 'regressed' : 'improved';
        } else if (deltaPct !== null && Math.abs(deltaPct) >= thresholdPct) {
            const worse = b.direction === 'lower-is-better' ? delta > 0 : delta < 0;
            status = worse ? 'regressed' : 'improved';
        }

        if (status === 'improved') improved += 1;
        else if (status === 'regressed') regressed += 1;
        else unchanged += 1;

        deltas.push({
            scenario: b.scenario,
            metric: b.metric,
            unit: b.unit,
            direction: b.direction,
            before: b.value,
            after: a.value,
            delta: Math.round(delta * 100) / 100,
            deltaPct: deltaPct === null ? null : Math.round(deltaPct * 100) / 100,
            status,
        });
    }

    return {
        schema: before.schema,
        thresholdPct,
        improved,
        regressed,
        unchanged,
        deltas,
    };
}

export function formatMarkdown(diff: DiffSummary): string {
    const lines = [
        `# Performance Diff (${diff.schema})`,
        '',
        `Summary: **${diff.improved} improved**, **${diff.regressed} regressed**, ${diff.unchanged} unchanged (threshold: ±${diff.thresholdPct}%).`,
        '',
        '| Scenario | Metric | Before | After | Delta | Status |',
        '|---|---|---:|---:|---:|---|',
    ];
    for (const d of diff.deltas) {
        const pct = d.deltaPct === null ? 'n/a' : `${d.deltaPct > 0 ? '+' : ''}${d.deltaPct.toFixed(1)}%`;
        const sign = d.delta > 0 ? '+' : '';
        const badge = d.status === 'improved' ? 'IMPROVED' : d.status === 'regressed' ? 'REGRESSED' : 'ok';
        lines.push(`| ${d.scenario} | \`${d.metric}\` | ${d.before} ${d.unit} | ${d.after} ${d.unit} | ${sign}${d.delta} (${pct}) | ${badge} |`);
    }
    return `${lines.join('\n')}\n`;
}

export function parseNonNegativeNumber(raw: string | undefined, flag: string): number {
    if (raw === undefined || raw.trim() === '') throw new Error(`${flag} requires a non-negative number`);
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${flag} expects a non-negative number, got '${raw}'`);
    return n;
}

if (import.meta.main) {
    const argv = process.argv.slice(2);
    const positional: string[] = [];
    let thresholdPct = 5;
    let failRegressionPct: number | null = null;
    let jsonOut: string | null = null;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '--threshold-pct') {
            thresholdPct = parseNonNegativeNumber(argv[++i], '--threshold-pct');
        } else if (arg === '--fail-regression-pct') {
            failRegressionPct = parseNonNegativeNumber(argv[++i], '--fail-regression-pct');
            thresholdPct = failRegressionPct;
        } else if (arg === '--json') {
            jsonOut = argv[++i] ?? null;
        } else if (arg === '--help' || arg === '-h') {
            console.log('Usage: bun scripts/perf/core-diff.ts <before.json> <after.json> [--threshold-pct 5] [--fail-regression-pct 15] [--json out.json]');
            process.exit(0);
        } else {
            positional.push(arg);
        }
    }

    if (positional.length < 2) {
        console.error('Expected <before.json> <after.json>');
        process.exit(2);
    }

    const beforeRaw = JSON.parse(readFileSync(positional[0]!, 'utf8')) as Record<string, unknown>;
    const afterRaw = JSON.parse(readFileSync(positional[1]!, 'utf8')) as Record<string, unknown>;
    const diff = diffScorecards(beforeRaw, afterRaw, thresholdPct);

    if (jsonOut) {
        writeFileSync(jsonOut, `${JSON.stringify(diff, null, 2)}\n`);
    }
    process.stdout.write(formatMarkdown(diff));

    if (failRegressionPct !== null && diff.regressed > 0) {
        console.error(`Regression gate failed: ${diff.regressed} metric(s) regressed by >= ${failRegressionPct}%`);
        process.exit(1);
    }
}
