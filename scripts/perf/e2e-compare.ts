#!/usr/bin/env bun
/**
 * Before/after comparator for Chromium CDP E2E stress reports (`e2e-ux-stats.json`
 * and `e2e-large-stats.json` produced by `e2e/perf/scale-ux.core.spec.ts` and
 * `e2e/perf/scale-large.core.spec.ts`).
 *
 * Usage:
 *   bun scripts/perf/e2e-compare.ts <baseline.json> <candidate.json> [--markdown] [--threshold=10] [--fail-on-regression]
 */

import { readFile } from 'node:fs/promises';
import type { PhaseProfile } from '../../e2e/perf/tracing';

export interface E2eKeystrokeSample {
    query: string;
    totalMs: number;
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
    resultRowsVisible: number;
}

export interface E2eAgentSample {
    tool: string;
    args: Record<string, unknown>;
    ok: boolean;
    durationMs: number;
    chars: number;
    estTokens: number;
    truncated: boolean;
}

export interface E2eReportShape {
    generatedAt?: string;
    engineMode?: string;
    timeline?: {
        tracks?: number;
        coldOpenMs?: number;
        scroll?: PhaseProfile;
        zoom?: PhaseProfile;
        drag?: PhaseProfile;
        playhead?: PhaseProfile;
    };
    canvas?: {
        patchNodes?: number;
        renderedCards?: number;
        coldOpenMs?: number;
        pan?: PhaseProfile;
        zoom?: PhaseProfile;
        knobTurns?: PhaseProfile;
    };
    librarySearch?: {
        itemCount?: number;
        openToPaintMs?: number;
        openProfile?: PhaseProfile;
        keystrokes?: E2eKeystrokeSample[];
        typingProfile?: PhaseProfile;
    };
    ctrlKSearch?: {
        itemCount?: number;
        keystrokes?: E2eKeystrokeSample[];
        typingProfile?: PhaseProfile;
    };
    agentE2E?: {
        tracks?: number;
        calls?: E2eAgentSample[];
    };
}

export interface PhaseDelta {
    phase: string;
    baseFps: number;
    candFps: number;
    baseP50Ms: number;
    candP50Ms: number;
    baseP95Ms: number;
    candP95Ms: number;
    p95PctChange: number;
    baseLongTaskMs: number;
    candLongTaskMs: number;
    baseLayouts: number;
    candLayouts: number;
    baseStyleRecalcs: number;
    candStyleRecalcs: number;
    baseDomNodes: number;
    candDomNodes: number;
    baseHeapMb: number;
    candHeapMb: number;
    status: 'improved' | 'regressed' | 'unchanged';
}

export interface KeystrokeDelta {
    surface: string;
    query: string;
    baseP50Ms: number;
    candP50Ms: number;
    p50PctChange: number;
    baseP95Ms: number;
    candP95Ms: number;
    status: 'improved' | 'regressed' | 'unchanged';
}

export interface AgentDelta {
    tool: string;
    baseMs: number;
    candMs: number;
    msPctChange: number;
    baseChars: number;
    candChars: number;
    baseTruncated: boolean;
    candTruncated: boolean;
    status: 'improved' | 'regressed' | 'unchanged';
}

export interface E2eComparison {
    thresholdPct: number;
    phases: PhaseDelta[];
    keystrokes: KeystrokeDelta[];
    agentCalls: AgentDelta[];
    improved: number;
    regressed: number;
    unchanged: number;
}

const round = (n: number, digits = 1): number => Number(n.toFixed(digits));

function pctChange(before: number, after: number): number {
    if (before === 0) return after === 0 ? 0 : 100;
    return round(((after - before) / before) * 100, 1);
}

function classifyLowerBetter(pct: number, thresholdPct: number): 'improved' | 'regressed' | 'unchanged' {
    if (pct <= -thresholdPct) return 'improved';
    if (pct >= thresholdPct) return 'regressed';
    return 'unchanged';
}

function collectPhases(report: E2eReportShape): Map<string, PhaseProfile> {
    const map = new Map<string, PhaseProfile>();
    const add = (name: string, p?: PhaseProfile) => {
        if (p) map.set(name, p);
    };
    add('timeline.scroll', report.timeline?.scroll);
    add('timeline.zoom', report.timeline?.zoom);
    add('timeline.drag', report.timeline?.drag);
    add('timeline.playhead', report.timeline?.playhead);
    add('canvas.pan', report.canvas?.pan);
    add('canvas.zoom', report.canvas?.zoom);
    add('canvas.knobTurns', report.canvas?.knobTurns);
    add('library.open', report.librarySearch?.openProfile);
    add('library.typing', report.librarySearch?.typingProfile);
    add('ctrlK.typing', report.ctrlKSearch?.typingProfile);
    return map;
}

/** Compare two Chrome CDP E2E reports across frame phases, keystrokes, and agent tool calls. */
export function compareE2eReports(baseline: E2eReportShape, candidate: E2eReportShape, thresholdPct = 10): E2eComparison {
    const basePhases = collectPhases(baseline);
    const candPhases = collectPhases(candidate);
    const phases: PhaseDelta[] = [];
    let improved = 0;
    let regressed = 0;
    let unchanged = 0;

    for (const [phase, b] of basePhases) {
        const c = candPhases.get(phase);
        if (!c) continue;
        const p95Pct = pctChange(b.frames.p95Ms, c.frames.p95Ms);
        const status = classifyLowerBetter(p95Pct, thresholdPct);
        if (status === 'improved') improved++;
        else if (status === 'regressed') regressed++;
        else unchanged++;
        phases.push({
            phase,
            baseFps: round(b.frames.fps),
            candFps: round(c.frames.fps),
            baseP50Ms: round(b.frames.p50Ms),
            candP50Ms: round(c.frames.p50Ms),
            baseP95Ms: round(b.frames.p95Ms),
            candP95Ms: round(c.frames.p95Ms),
            p95PctChange: p95Pct,
            baseLongTaskMs: round(b.browser.longTaskTotalMs),
            candLongTaskMs: round(c.browser.longTaskTotalMs),
            baseLayouts: b.browser.layoutCountDelta,
            candLayouts: c.browser.layoutCountDelta,
            baseStyleRecalcs: b.browser.recalcStyleCountDelta,
            candStyleRecalcs: c.browser.recalcStyleCountDelta,
            baseDomNodes: b.browser.domNodes,
            candDomNodes: c.browser.domNodes,
            baseHeapMb: round(b.browser.jsHeapUsedMb),
            candHeapMb: round(c.browser.jsHeapUsedMb),
            status,
        });
    }

    const keystrokes: KeystrokeDelta[] = [];
    const compareKeys = (surface: string, bList?: E2eKeystrokeSample[], cList?: E2eKeystrokeSample[]) => {
        if (!bList || !cList) return;
        const cByQuery = new Map(cList.map((k) => [k.query, k]));
        for (const b of bList) {
            const c = cByQuery.get(b.query);
            if (!c) continue;
            const p50Pct = pctChange(b.p50Ms, c.p50Ms);
            const status = classifyLowerBetter(p50Pct, thresholdPct);
            if (status === 'improved') improved++;
            else if (status === 'regressed') regressed++;
            else unchanged++;
            keystrokes.push({
                surface,
                query: b.query,
                baseP50Ms: round(b.p50Ms),
                candP50Ms: round(c.p50Ms),
                p50PctChange: p50Pct,
                baseP95Ms: round(b.p95Ms),
                candP95Ms: round(c.p95Ms),
                status,
            });
        }
    };
    compareKeys('library', baseline.librarySearch?.keystrokes, candidate.librarySearch?.keystrokes);
    compareKeys('ctrlK', baseline.ctrlKSearch?.keystrokes, candidate.ctrlKSearch?.keystrokes);

    const agentCalls: AgentDelta[] = [];
    if (baseline.agentE2E?.calls && candidate.agentE2E?.calls) {
        const keyOf = (a: E2eAgentSample) => `${a.tool}:${JSON.stringify(a.args)}`;
        const cByKey = new Map(candidate.agentE2E.calls.map((c) => [keyOf(c), c]));
        for (const b of baseline.agentE2E.calls) {
            const c = cByKey.get(keyOf(b));
            if (!c) continue;
            const msPct = pctChange(b.durationMs, c.durationMs);
            const status = classifyLowerBetter(msPct, thresholdPct);
            if (status === 'improved') improved++;
            else if (status === 'regressed') regressed++;
            else unchanged++;
            agentCalls.push({
                tool: b.tool,
                baseMs: round(b.durationMs),
                candMs: round(c.durationMs),
                msPctChange: msPct,
                baseChars: b.chars,
                candChars: c.chars,
                baseTruncated: b.truncated,
                candTruncated: c.truncated,
                status,
            });
        }
    }

    return { thresholdPct, phases, keystrokes, agentCalls, improved, regressed, unchanged };
}

const fmtPct = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;

export function formatE2eMarkdown(diff: E2eComparison): string {
    const lines: string[] = [
        '### Chrome CDP Browser E2E Comparison',
        '',
        `Threshold: ±${diff.thresholdPct}% · **${diff.improved} improved**, **${diff.regressed} regressed**, ${diff.unchanged} unchanged`,
    ];

    if (diff.phases.length > 0) {
        lines.push(
            '',
            '| Phase | FPS (base→cand) | p95 frame (base→cand) | Δ p95 | Long-task ms | Layouts | Style recalcs | DOM nodes | Heap MB | Status |',
            '|---|---:|---:|---:|---:|---:|---:|---:|---:|---|',
        );
        for (const p of diff.phases) {
            lines.push(
                `| ${p.phase} | ${p.baseFps}→${p.candFps} | ${p.baseP95Ms}→${p.candP95Ms} ms | ${fmtPct(p.p95PctChange)} | ${p.baseLongTaskMs}→${p.candLongTaskMs} | ${p.baseLayouts}→${p.candLayouts} | ${p.baseStyleRecalcs}→${p.candStyleRecalcs} | ${p.baseDomNodes}→${p.candDomNodes} | ${p.baseHeapMb}→${p.candHeapMb} | ${p.status.toUpperCase()} |`,
            );
        }
    }

    if (diff.keystrokes.length > 0) {
        lines.push(
            '',
            '#### Keystroke-to-Paint Latency',
            '',
            '| Surface | Query | p50 (base→cand) | Δ p50 | p95 (base→cand) | Status |',
            '|---|---|---:|---:|---:|---|',
        );
        for (const k of diff.keystrokes) {
            lines.push(`| ${k.surface} | \`${k.query}\` | ${k.baseP50Ms}→${k.candP50Ms} ms | ${fmtPct(k.p50PctChange)} | ${k.baseP95Ms}→${k.candP95Ms} ms | ${k.status.toUpperCase()} |`);
        }
    }

    if (diff.agentCalls.length > 0) {
        lines.push(
            '',
            '#### In-Browser Agent Tool Calls',
            '',
            '| Tool | Latency (base→cand) | Δ ms | Chars (base→cand) | Truncated | Status |',
            '|---|---:|---:|---:|---|---|',
        );
        for (const a of diff.agentCalls) {
            lines.push(
                `| \`${a.tool}\` | ${a.baseMs}→${a.candMs} ms | ${fmtPct(a.msPctChange)} | ${a.baseChars}→${a.candChars} | ${a.baseTruncated}→${a.candTruncated} | ${a.status.toUpperCase()} |`,
            );
        }
    }

    return lines.join('\n');
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const positional = args.filter((a) => !a.startsWith('--'));
    const failOnRegression = args.includes('--fail-on-regression');
    const thresholdRaw = args.find((a) => a.startsWith('--threshold='))?.split('=')[1];
    const thresholdPct = thresholdRaw !== undefined ? Number(thresholdRaw) : 10;

    if (positional.length < 2 || !Number.isFinite(thresholdPct) || thresholdPct < 0) {
        console.error('Usage: bun scripts/perf/e2e-compare.ts <baseline.json> <candidate.json> [--threshold=10] [--fail-on-regression]');
        process.exit(1);
    }

    const baseline = JSON.parse(await readFile(positional[0]!, 'utf8')) as E2eReportShape;
    const candidate = JSON.parse(await readFile(positional[1]!, 'utf8')) as E2eReportShape;
    const diff = compareE2eReports(baseline, candidate, thresholdPct);
    console.log(formatE2eMarkdown(diff));
    if (failOnRegression && diff.regressed > 0) process.exit(2);
}

if (import.meta.main) {
    await main();
}
