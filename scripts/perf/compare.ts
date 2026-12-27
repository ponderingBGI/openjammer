#!/usr/bin/env bun
/**
 * Deterministic before/after comparison tool for OpenJammer scale benchmark JSON reports.
 *
 * Usage:
 *   bun scripts/perf/compare.ts <baseline.json> <candidate.json> [--markdown] [--threshold=5] [--fail-on-regression]
 */

import { readFile } from 'node:fs/promises';

export interface BenchMetric {
    id: string;
    suite: 'timeline' | 'graph' | 'search' | 'agent';
    scale: string;
    label: string;
    samples: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    meanMs: number;
    maxMs: number;
    heapDeltaMb?: number;
    payloadBytes?: number;
    payloadChars?: number;
    estTokens?: number;
    truncated?: boolean;
    extra?: Record<string, string | number | boolean>;
}

export interface ScaleBenchReport {
    schemaVersion: 1;
    generatedAt: string;
    gitSha: string;
    gitBranch: string;
    runtime: string;
    cpuCount: number;
    scaleMode: 'quick' | 'full';
    metrics: BenchMetric[];
}

export type DeltaStatus = 'improved' | 'regressed' | 'unchanged' | 'added' | 'removed';

export interface MetricDelta {
    id: string;
    suite: BenchMetric['suite'];
    scale: string;
    label: string;
    status: DeltaStatus;
    baselineP50Ms: number | null;
    candidateP50Ms: number | null;
    p50PctChange: number | null;
    speedup: number | null;
    baselineP95Ms: number | null;
    candidateP95Ms: number | null;
    p95PctChange: number | null;
    baselinePayloadChars: number | null;
    candidatePayloadChars: number | null;
    payloadPctChange: number | null;
}

export interface ComparisonSummary {
    baselineSha: string;
    candidateSha: string;
    thresholdPct: number;
    improved: number;
    regressed: number;
    unchanged: number;
    added: number;
    removed: number;
    deltas: MetricDelta[];
}

const round = (n: number, digits = 2): number => Number(n.toFixed(digits));

function pctChange(before: number, after: number): number {
    if (before === 0) return after === 0 ? 0 : 100;
    return round(((after - before) / before) * 100, 1);
}

/** Compare two scale benchmark reports and classify each metric against `thresholdPct`. */
export function compareReports(
    baseline: ScaleBenchReport,
    candidate: ScaleBenchReport,
    thresholdPct = 5,
): ComparisonSummary {
    const baseById = new Map(baseline.metrics.map((m) => [m.id, m]));
    const candById = new Map(candidate.metrics.map((m) => [m.id, m]));
    const allIds = [...new Set([...baseline.metrics.map((m) => m.id), ...candidate.metrics.map((m) => m.id)])];

    const deltas: MetricDelta[] = [];
    let improved = 0;
    let regressed = 0;
    let unchanged = 0;
    let added = 0;
    let removed = 0;

    for (const id of allIds) {
        const before = baseById.get(id);
        const after = candById.get(id);
        if (before && after) {
            const p50Pct = pctChange(before.p50Ms, after.p50Ms);
            const p95Pct = pctChange(before.p95Ms, after.p95Ms);
            const speedup = after.p50Ms > 0 ? round(before.p50Ms / after.p50Ms, 2) : null;
            const payloadPct =
                before.payloadChars !== undefined && after.payloadChars !== undefined
                    ? pctChange(before.payloadChars, after.payloadChars)
                    : null;
            let status: DeltaStatus = 'unchanged';
            if (p50Pct <= -thresholdPct) {
                status = 'improved';
                improved++;
            } else if (p50Pct >= thresholdPct) {
                status = 'regressed';
                regressed++;
            } else {
                unchanged++;
            }
            deltas.push({
                id,
                suite: after.suite,
                scale: after.scale,
                label: after.label,
                status,
                baselineP50Ms: before.p50Ms,
                candidateP50Ms: after.p50Ms,
                p50PctChange: p50Pct,
                speedup,
                baselineP95Ms: before.p95Ms,
                candidateP95Ms: after.p95Ms,
                p95PctChange: p95Pct,
                baselinePayloadChars: before.payloadChars ?? null,
                candidatePayloadChars: after.payloadChars ?? null,
                payloadPctChange: payloadPct,
            });
        } else if (after) {
            added++;
            deltas.push({
                id,
                suite: after.suite,
                scale: after.scale,
                label: after.label,
                status: 'added',
                baselineP50Ms: null,
                candidateP50Ms: after.p50Ms,
                p50PctChange: null,
                speedup: null,
                baselineP95Ms: null,
                candidateP95Ms: after.p95Ms,
                p95PctChange: null,
                baselinePayloadChars: null,
                candidatePayloadChars: after.payloadChars ?? null,
                payloadPctChange: null,
            });
        } else if (before) {
            removed++;
            deltas.push({
                id,
                suite: before.suite,
                scale: before.scale,
                label: before.label,
                status: 'removed',
                baselineP50Ms: before.p50Ms,
                candidateP50Ms: null,
                p50PctChange: null,
                speedup: null,
                baselineP95Ms: before.p95Ms,
                candidateP95Ms: null,
                p95PctChange: null,
                baselinePayloadChars: before.payloadChars ?? null,
                candidatePayloadChars: null,
                payloadPctChange: null,
            });
        }
    }

    return {
        baselineSha: baseline.gitSha,
        candidateSha: candidate.gitSha,
        thresholdPct,
        improved,
        regressed,
        unchanged,
        added,
        removed,
        deltas,
    };
}

const fmtMs = (n: number | null): string => (n === null ? '—' : `${n.toFixed(2)} ms`);
const fmtPct = (n: number | null): string => (n === null ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`);
const fmtSpeedup = (n: number | null): string => (n === null ? '—' : `${n.toFixed(2)}×`);

const STATUS_BADGE: Record<DeltaStatus, string> = {
    improved: 'FAST',
    regressed: 'SLOW',
    unchanged: 'SAME',
    added: 'NEW',
    removed: 'GONE',
};

/** Format a comparison summary as a GitHub-flavored Markdown report for PRs and reviews. */
export function formatMarkdownDiff(summary: ComparisonSummary): string {
    const lines: string[] = [
        `### Scale Benchmark Comparison (\`${summary.baselineSha}\` → \`${summary.candidateSha}\`)`,
        '',
        `Threshold: ±${summary.thresholdPct}% · **${summary.improved} improved**, **${summary.regressed} regressed**, ${summary.unchanged} unchanged` +
            (summary.added ? `, ${summary.added} added` : '') +
            (summary.removed ? `, ${summary.removed} removed` : ''),
        '',
        '| Suite | Scale | Benchmark | Base p50 | Cand p50 | Δ p50 | Speedup | Base p95 | Cand p95 | Status |',
        '|---|---|---|---:|---:|---:|---:|---:|---:|---|',
    ];
    for (const d of summary.deltas) {
        lines.push(
            `| ${d.suite} | ${d.scale} | ${d.label} | ${fmtMs(d.baselineP50Ms)} | ${fmtMs(d.candidateP50Ms)} | ${fmtPct(d.p50PctChange)} | ${fmtSpeedup(d.speedup)} | ${fmtMs(d.baselineP95Ms)} | ${fmtMs(d.candidateP95Ms)} | ${STATUS_BADGE[d.status]} |`,
        );
    }

    const withPayload = summary.deltas.filter((d) => d.baselinePayloadChars !== null || d.candidatePayloadChars !== null);
    if (withPayload.length > 0) {
        lines.push('', '#### Agent Payload Sizes', '', '| Scale | Benchmark | Base chars | Cand chars | Δ chars |', '|---|---|---:|---:|---:|');
        for (const d of withPayload) {
            const b = d.baselinePayloadChars === null ? '—' : d.baselinePayloadChars.toLocaleString('en-US');
            const c = d.candidatePayloadChars === null ? '—' : d.candidatePayloadChars.toLocaleString('en-US');
            lines.push(`| ${d.scale} | ${d.label} | ${b} | ${c} | ${fmtPct(d.payloadPctChange)} |`);
        }
    }

    return lines.join('\n');
}

/** Format a compact aligned terminal table. */
export function formatTerminalDiff(summary: ComparisonSummary): string {
    const rows = summary.deltas.map((d) => [
        `[${STATUS_BADGE[d.status]}]`,
        `${d.suite}/${d.scale}`,
        d.label,
        `${fmtMs(d.baselineP50Ms)} -> ${fmtMs(d.candidateP50Ms)}`,
        `${fmtPct(d.p50PctChange)} (${fmtSpeedup(d.speedup)})`,
    ]);
    const widths = [0, 1, 2, 3, 4].map((col) => Math.max(...rows.map((r) => r[col]!.length), 4));
    const header = `Scale Benchmark Diff: ${summary.baselineSha} -> ${summary.candidateSha} (threshold ±${summary.thresholdPct}% | +${summary.improved} fast, -${summary.regressed} slow, =${summary.unchanged})`;
    return [header, ...rows.map((r) => r.map((cell, i) => cell.padEnd(widths[i]!)).join('  '))].join('\n');
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const positional = args.filter((a) => !a.startsWith('--'));
    const markdown = args.includes('--markdown');
    const failOnRegression = args.includes('--fail-on-regression');
    const thresholdArg = args.find((a) => a.startsWith('--threshold='));
    const thresholdPct = thresholdArg ? Number(thresholdArg.split('=')[1]) : 5;

    if (positional.length < 2 || !Number.isFinite(thresholdPct) || thresholdPct < 0) {
        console.error('Usage: bun scripts/perf/compare.ts <baseline.json> <candidate.json> [--markdown] [--threshold=5] [--fail-on-regression]');
        process.exit(1);
    }

    const [basePath, candPath] = positional as [string, string];
    const baseline = JSON.parse(await readFile(basePath, 'utf8')) as ScaleBenchReport;
    const candidate = JSON.parse(await readFile(candPath, 'utf8')) as ScaleBenchReport;
    const summary = compareReports(baseline, candidate, thresholdPct);

    console.log(markdown ? formatMarkdownDiff(summary) : formatTerminalDiff(summary));
    if (failOnRegression && summary.regressed > 0) process.exit(2);
}

if (import.meta.main) {
    await main();
}
