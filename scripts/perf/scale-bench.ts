#!/usr/bin/env bun
/**
 * OpenJammer Scale Benchmark Suite (Timeline, Graph Projection, Library/Semantic Search, Agent UX).
 *
 * Deterministic, fast stress harness measuring scaling cliffs from 100 -> 500 -> 1,000 tracks/nodes
 * and 10k -> 50k -> 100k library/semantic items. Emits machine-readable JSON for `scripts/perf/compare.ts`.
 *
 * Usage:
 *   bun scripts/perf/scale-bench.ts [--suite=all|timeline|graph|search|agent] [--scale=quick|full] [--out=perf-results/scale.json]
 */

import './storageShim';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { dirname } from 'node:path';
import { planAll, printLevels } from '../../src/ai/ask/levels';
import { planMusic, printMusic, splitMusic, type Players } from '../../src/ai/ask/music';
import { Meanings } from '../../src/ai/meaning/words';
import { virtualizationWindow } from '../../src/components/Arrangement/geometry';
import { soundsFor } from '../../src/components/Ask/commands';
import { searched, shelfRows, tagChoices, type ShelfRow } from '../../src/components/Library/shelf';
import type { CoreInside } from '../../src/core/CoreSession';
import { drivenByNode, emptyOverlay, keepUnchanged, placeOf, projectGraph } from '../../src/core/projection';
import { describeArrangement } from '../../src/song/describe';
import { seededRandom } from '../../src/song/fixtures/prng';
import {
    buildScaledArrangement,
    buildScaledCoreModel,
    buildScaledLibrary,
    buildSyntheticMeaningTable,
} from '../../src/song/fixtures/scaleFixtures';
import { normalizeArrangement } from '../../src/song/normalize';
import { moveClips, moveNotes, quantizeNotes } from '../../src/song/ops';
import { applyVerbs, type Verb } from '../../src/song/verbs';
import type { BenchMetric, ScaleBenchReport } from './compare';

type SuiteName = 'timeline' | 'graph' | 'search' | 'agent';

/** Matches `MOST_TEXT` in `src/ai/ask/runTool.ts` (truncation ceiling for agent tool replies). */
const AGENT_TEXT_CAP = 24_000;

const round = (n: number, digits = 3): number => Number(n.toFixed(digits));

function percentile(sorted: readonly number[], fraction: number): number {
    if (!sorted.length) return 0;
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
    return sorted[index]!;
}

let streamProgress = true;

function measureSync<T>(
    meta: Pick<BenchMetric, 'id' | 'suite' | 'scale' | 'label'>,
    fn: () => T,
    options: { warmup?: number; samples?: number; maxTotalMs?: number; inspect?: (result: T) => Partial<BenchMetric> } = {},
): BenchMetric {
    const requestedWarmup = options.warmup ?? 1;
    const targetSamples = options.samples ?? 7;
    const maxTotalMs = options.maxTotalMs ?? 3_000;

    let lastResult!: T;
    const times: number[] = [];
    const heapBefore = process.memoryUsage().heapUsed;
    const suiteStart = performance.now();

    // Probe first iteration: if it is fast (<300ms), treat it as warmup;
    // if it is already a slow scaling cliff, keep it as sample 1 so we don't stall.
    if (requestedWarmup > 0) {
        const w0 = performance.now();
        lastResult = fn();
        const wdt = performance.now() - w0;
        if (wdt >= 300) {
            times.push(wdt);
        } else {
            for (let i = 1; i < requestedWarmup; i++) lastResult = fn();
        }
    }

    while (times.length < targetSamples) {
        if (times.length >= 1 && performance.now() - suiteStart > maxTotalMs) break;
        const t0 = performance.now();
        lastResult = fn();
        const dt = performance.now() - t0;
        times.push(dt);
        if (dt >= maxTotalMs / 2) break;
    }
    const heapAfter = process.memoryUsage().heapUsed;

    const sorted = [...times].sort((a, b) => a - b);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    const extraFields = options.inspect ? options.inspect(lastResult) : {};

    const metric: BenchMetric = {
        ...meta,
        samples: times.length,
        p50Ms: round(percentile(sorted, 0.5)),
        p95Ms: round(percentile(sorted, 0.95)),
        p99Ms: round(percentile(sorted, 0.99)),
        meanMs: round(mean),
        maxMs: round(sorted.at(-1) ?? 0),
        heapDeltaMb: round((heapAfter - heapBefore) / (1024 * 1024), 2),
        ...extraFields,
    };
    if (streamProgress) {
        const payload = metric.payloadChars !== undefined ? ` | ${(metric.payloadChars / 1024).toFixed(1)}k chars` : '';
        console.log(`  [${metric.suite}] ${metric.scale.padEnd(16)} ${metric.label.padEnd(44)} p50=${metric.p50Ms.toFixed(2).padStart(8)}ms (n=${metric.samples})${payload}`);
    }
    return metric;
}

function payloadStats(text: string): Pick<BenchMetric, 'payloadBytes' | 'payloadChars' | 'estTokens' | 'truncated'> {
    const payloadChars = text.length;
    const payloadBytes = Buffer.byteLength(text, 'utf8');
    return {
        payloadBytes,
        payloadChars,
        estTokens: Math.ceil(payloadChars / 4),
        truncated: payloadChars > AGENT_TEXT_CAP,
    };
}

function runTimelineSuite(full: boolean): BenchMetric[] {
    const metrics: BenchMetric[] = [];
    const tiers = full
        ? [
              { label: '100t', tracks: 100, clipsPerTrack: 20, notesPerClip: 25 },
              { label: '500t', tracks: 500, clipsPerTrack: 16, notesPerClip: 16 },
              { label: '1000t', tracks: 1_000, clipsPerTrack: 16, notesPerClip: 16 },
          ]
        : [
              { label: '100t', tracks: 100, clipsPerTrack: 20, notesPerClip: 25 },
              { label: '500t', tracks: 500, clipsPerTrack: 16, notesPerClip: 16 },
          ];

    for (const tier of tiers) {
        const raw = buildScaledArrangement({
            tracks: tier.tracks,
            clipsPerTrack: tier.clipsPerTrack,
            notesPerClip: tier.notesPerClip,
        });
        const normalized = normalizeArrangement(raw);
        const totalNotes = Object.values(normalized.sources ?? {})
            .filter((s) => s.kind === 'midi')
            .reduce((sum, s) => sum + s.notes.length, 0);
        const scale = `${tier.label}/${Math.round(totalNotes / 1000)}k-notes`;

        metrics.push(
            measureSync(
                { id: `timeline.normalize.${tier.label}`, suite: 'timeline', scale, label: 'normalizeArrangement (idempotent)' },
                () => normalizeArrangement(normalized),
                { warmup: 1, samples: tier.tracks >= 500 ? 3 : 5, maxTotalMs: 5_000 },
            ),
        );

        const rng = seededRandom(0x1010 + tier.tracks);
        const trackIds = normalized.tracks.map((t) => t.id!);
        const verbStorm: Verb[] = Array.from({ length: 1_000 }, (_, i) => {
            const trackId = trackIds[rng.int(0, trackIds.length - 1)]!;
            switch (i % 5) {
                case 0: return { kind: 'setTrackMute', trackId, mute: i % 2 === 0 };
                case 1: return { kind: 'setTrackSolo', trackId, solo: i % 2 === 1 };
                case 2: return { kind: 'setTrackGain', trackId, gainDb: -6 + (i % 12) };
                case 3: return { kind: 'setTrackPan', trackId, pan: ((i % 20) - 10) / 10 };
                default: return { kind: 'setTrackName', trackId, name: `Mix ${i}` };
            }
        });
        metrics.push(
            measureSync(
                { id: `timeline.applyVerbs.1k.${tier.label}`, suite: 'timeline', scale, label: 'applyVerbs (1k mixed track verbs)' },
                () => applyVerbs(normalized, verbStorm),
                { warmup: 1, samples: 5, maxTotalMs: 4_000 },
            ),
        );

        const sampleClips = [
            normalized.tracks[0]!.clips[0]!.id!,
            normalized.tracks[Math.floor(normalized.tracks.length / 2)]!.clips[0]!.id!,
            normalized.tracks.at(-1)!.clips.at(-1)!.id!,
        ];
        metrics.push(
            measureSync(
                { id: `timeline.moveClips.3.${tier.label}`, suite: 'timeline', scale, label: 'moveClips (3 clips across song)' },
                () => moveClips(normalized, sampleClips, 960),
                { warmup: 1, samples: 7, maxTotalMs: 3_000 },
            ),
        );

        const sampleNoteIds: string[] = [];
        for (const source of Object.values(normalized.sources ?? {})) {
            if (source.kind !== 'midi') continue;
            for (const note of source.notes) {
                if (note.id) sampleNoteIds.push(note.id);
                if (sampleNoteIds.length >= 64) break;
            }
            if (sampleNoteIds.length >= 64) break;
        }
        metrics.push(
            measureSync(
                { id: `timeline.moveNotes.64.${tier.label}`, suite: 'timeline', scale, label: 'moveNotes (64 notes)' },
                () => moveNotes(normalized, sampleNoteIds, 480, 2),
                { warmup: 1, samples: 5, maxTotalMs: 4_000 },
            ),
        );
        metrics.push(
            measureSync(
                { id: `timeline.quantizeNotes.64.${tier.label}`, suite: 'timeline', scale, label: 'quantizeNotes (64 notes)' },
                () => quantizeNotes(normalized, sampleNoteIds, { startGrid: 240, strength: 100 }),
                { warmup: 1, samples: 5, maxTotalMs: 4_000 },
            ),
        );

        const trackHeights = normalized.tracks.map((t) => 72 + ((t.automation?.length ?? 0) > 0 ? 96 : 0));
        const scrollSweep = Array.from({ length: 240 }, (_, i) => ({
            left: i * 1_280,
            top: i * Math.max(40, Math.floor((trackHeights.length * 168) / 240)),
            width: 1_440,
            height: 900,
        }));
        metrics.push(
            measureSync(
                { id: `timeline.virtualization.240.${tier.label}`, suite: 'timeline', scale, label: 'virtualizationWindow (240 scroll frames)' },
                () => {
                    let checksum = 0;
                    for (const view of scrollSweep) {
                        const w = virtualizationWindow(trackHeights, view, 0.08, 200, 46);
                        checksum += w.firstLane + w.lastLane;
                    }
                    return checksum;
                },
                { warmup: 2, samples: 9 },
            ),
        );
    }

    return metrics;
}

function runGraphSuite(full: boolean): BenchMetric[] {
    const metrics: BenchMetric[] = [];
    const tiers = full
        ? [
              { label: '100n', voices: 9, lfos: 0 },
              { label: '500n', voices: 45, lfos: 4 },
              { label: '1000n', voices: 90, lfos: 9 },
          ]
        : [
              { label: '100n', voices: 9, lfos: 0 },
              { label: '500n', voices: 45, lfos: 4 },
              { label: '1000n', voices: 90, lfos: 9 },
          ];

    for (const tier of tiers) {
        const model = buildScaledCoreModel({ voices: tier.voices, lfos: tier.lfos });
        const nodeCount = model.patch.nodes.size;
        const wireCount = model.patch.wires.size;
        const scale = `${nodeCount}n/${wireCount}w`;

        metrics.push(
            measureSync(
                { id: `graph.drivenByNode.${tier.label}`, suite: 'graph', scale, label: 'drivenByNode' },
                () => drivenByNode(model),
                { warmup: 2, samples: 9 },
            ),
        );

        metrics.push(
            measureSync(
                { id: `graph.projectGraph.cold.${tier.label}`, suite: 'graph', scale, label: 'projectGraph (cold)' },
                () => projectGraph(model, emptyOverlay()),
                { warmup: 1, samples: 7, maxTotalMs: 4_000 },
            ),
        );

        const overlay = emptyOverlay();
        const baselineSlice = projectGraph(model, overlay);
        let toggle = false;
        metrics.push(
            measureSync(
                { id: `graph.knobTurn.reproject.${tier.label}`, suite: 'graph', scale, label: 'projectGraph + keepUnchanged (1 knob change)' },
                () => {
                    toggle = !toggle;
                    model.patch.nodes.get('o0')!.sets.set('freq', toggle ? '110' : '220');
                    const next = projectGraph(model, overlay);
                    return keepUnchanged(baselineSlice, next);
                },
                { warmup: 2, samples: 9, maxTotalMs: 4_000 },
            ),
        );
    }

    return metrics;
}

function runSearchSuite(full: boolean): BenchMetric[] {
    const metrics: BenchMetric[] = [];
    const libraryCounts = full ? [10_000, 50_000, 100_000] : [10_000, 50_000];
    const table = buildSyntheticMeaningTable({ dims: 128 });
    const noopPlace = (_sound: ShelfRow) => {};

    for (const count of libraryCounts) {
        const tag = `${count / 1000}k`;
        const fixture = buildScaledLibrary({ count });
        const always = new Set(fixture.folders.map((f) => f.name.toLowerCase().replace(/\s+/g, '')));

        let rows: ShelfRow[] = [];
        metrics.push(
            measureSync(
                { id: `search.shelfRows.cold.${tag}`, suite: 'search', scale: `${tag} items`, label: 'shelfRows (cold build + sort)' },
                () => {
                    rows = shelfRows(fixture.kept, fixture.folders, fixture.said);
                    return rows.length;
                },
                { warmup: 0, samples: 1 },
            ),
        );
        metrics.push(
            measureSync(
                { id: `search.shelfRows.warm.${tag}`, suite: 'search', scale: `${tag} items`, label: 'shelfRows (warm re-sort)' },
                () => shelfRows(fixture.kept, fixture.folders, fixture.said),
                { warmup: 1, samples: count >= 100_000 ? 3 : 5, maxTotalMs: 4_000 },
            ),
        );

        metrics.push(
            measureSync(
                { id: `search.searched.text.${tag}`, suite: 'search', scale: `${tag} items`, label: 'searched ("warm pad")' },
                () => searched(rows, { words: 'warm pad', tags: [] }),
                { warmup: 2, samples: 9, inspect: (r) => ({ extra: { hits: r.length } }) },
            ),
        );

        metrics.push(
            measureSync(
                { id: `search.searched.faceted.${tag}`, suite: 'search', scale: `${tag} items`, label: 'searched ("120-128 Am" + tag)' },
                () => searched(rows, { words: '120-128 Am', tags: ['deephouse'] }),
                { warmup: 2, samples: 9, inspect: (r) => ({ extra: { hits: r.length } }) },
            ),
        );

        metrics.push(
            measureSync(
                { id: `search.tagChoices.${tag}`, suite: 'search', scale: `${tag} items`, label: 'tagChoices (full facet scan)' },
                () => tagChoices(rows, [], always),
                { warmup: 1, samples: 5, maxTotalMs: 4_000 },
            ),
        );

        metrics.push(
            measureSync(
                { id: `search.soundsFor.cold.${tag}`, suite: 'search', scale: `${tag} items`, label: 'soundsFor (Ctrl+K cold "warm pad")' },
                () => {
                    // Alternate query so module-level incremental cache does not mask cold scan
                    soundsFor('xyz-reset', rows, noopPlace, true);
                    return soundsFor('warm pad', rows, noopPlace, true);
                },
                { warmup: 1, samples: 7, maxTotalMs: 4_000 },
            ),
        );

        metrics.push(
            measureSync(
                { id: `search.soundsFor.keystroke.${tag}`, suite: 'search', scale: `${tag} items`, label: 'soundsFor (4-char incremental typing)' },
                () => {
                    soundsFor('war', rows, noopPlace, true);
                    soundsFor('warm', rows, noopPlace, true);
                    soundsFor('warm ', rows, noopPlace, true);
                    return soundsFor('warm p', rows, noopPlace, true);
                },
                { warmup: 1, samples: 7, maxTotalMs: 4_000 },
            ),
        );
    }

    const semanticCounts = full ? [1_000, 10_000, 50_000, 100_000] : [1_000, 10_000, 50_000];
    const maxSemanticFixture = buildScaledLibrary({ count: Math.max(...semanticCounts) });
    for (const count of semanticCounts) {
        const tag = `${count / 1000}k`;
        const subset = maxSemanticFixture.things.slice(0, count);
        let meanings = new Meanings(table);

        metrics.push(
            measureSync(
                { id: `search.semantic.hold.${tag}`, suite: 'search', scale: `${tag} items/128d`, label: 'Meanings.hold (indexing)' },
                () => {
                    meanings = new Meanings(table);
                    meanings.hold(subset);
                },
                { warmup: 1, samples: count >= 50_000 ? 3 : 5, maxTotalMs: 4_000 },
            ),
        );

        const queries = ['dark analog pad', 'punchy house kick', 'lush ambient reverb', 'vintage warm piano'];
        let qIdx = 0;
        metrics.push(
            measureSync(
                { id: `search.semantic.near.${tag}`, suite: 'search', scale: `${tag} items/128d`, label: 'Meanings.near (cosine query)' },
                () => meanings.near(queries[qIdx++ % queries.length]!),
                { warmup: 1, samples: count >= 50_000 ? 5 : 9, maxTotalMs: 5_000, inspect: (r) => ({ extra: { hits: r.length } }) },
            ),
        );
    }

    return metrics;
}

function runAgentSuite(full: boolean, includeCliff: boolean): BenchMetric[] {
    const metrics: BenchMetric[] = [];
    const emptyInsides: ReadonlyMap<string, CoreInside> = new Map();
    const emptyClaimed = new Set<string>();
    const emptySends = new Map();

    const graphTiers = full
        ? [
              { label: '100n', voices: 9, lfos: 0 },
              { label: '500n', voices: 45, lfos: 4 },
              { label: '1000n', voices: 90, lfos: 9 },
          ]
        : [
              { label: '100n', voices: 9, lfos: 0 },
              { label: '500n', voices: 45, lfos: 4 },
              { label: '1000n', voices: 90, lfos: 9 },
          ];

    for (const tier of graphTiers) {
        const model = buildScaledCoreModel({ voices: tier.voices, lfos: tier.lfos });
        const scale = `${model.patch.nodes.size}n`;

        metrics.push(
            measureSync(
                { id: `agent.look.patch.${tier.label}`, suite: 'agent', scale, label: 'printLevels (look patch)' },
                () => printLevels(model, emptyInsides),
                { warmup: 1, samples: 7, inspect: payloadStats },
            ),
        );

        const editText = 'set o0.freq 440\nset f0_0.cutoff 1800\nnode fx_new audio.lowpass cutoff=900\nwire g0_3.audio -> fx_new.audio';
        metrics.push(
            measureSync(
                { id: `agent.edit.planPatch.${tier.label}`, suite: 'agent', scale, label: 'planAll (4-line targeted patch edit)' },
                () =>
                    planAll(model, emptyInsides, emptyClaimed, editText, () => ({
                        placeOf: (id) => placeOf(model.layout, id),
                    })),
                {
                    warmup: 1,
                    samples: 7,
                    inspect: (res) => ({ extra: { ok: !('refused' in res) } }),
                },
            ),
        );
    }

    const songTiers = full
        ? [
              { label: '100t', tracks: 100, clipsPerTrack: 20, notesPerClip: 25 },
              { label: '500t', tracks: 500, clipsPerTrack: 16, notesPerClip: 16 },
              { label: '1000t', tracks: 1_000, clipsPerTrack: 16, notesPerClip: 16 },
          ]
        : [
              { label: '100t', tracks: 100, clipsPerTrack: 20, notesPerClip: 25 },
              { label: '500t', tracks: 500, clipsPerTrack: 16, notesPerClip: 16 },
          ];

    for (const tier of songTiers) {
        const song = normalizeArrangement(
            buildScaledArrangement({
                tracks: tier.tracks,
                clipsPerTrack: tier.clipsPerTrack,
                notesPerClip: tier.notesPerClip,
            }),
        );
        const scale = `${tier.label}`;
        const kindOf = () => 'instrument.synth';

        if (tier.tracks < 500 || includeCliff) {
            metrics.push(
                measureSync(
                    { id: `agent.look.song.full.${tier.label}`, suite: 'agent', scale, label: 'printMusic (look song full)' },
                    () => printMusic(song, false, kindOf, emptySends),
                    { warmup: 1, samples: tier.tracks >= 100 ? 1 : 5, maxTotalMs: 5_000, inspect: payloadStats },
                ),
            );

            metrics.push(
                measureSync(
                    { id: `agent.look.song.bars1_8.${tier.label}`, suite: 'agent', scale, label: 'printMusic (look song bars 1-8)' },
                    () => printMusic(song, false, kindOf, emptySends, [1, 8]),
                    { warmup: 1, samples: tier.tracks >= 100 ? 1 : 5, maxTotalMs: 5_000, inspect: payloadStats },
                ),
            );
        }

        metrics.push(
            measureSync(
                { id: `agent.readSong.describe.${tier.label}`, suite: 'agent', scale, label: 'describeArrangement (read_song)' },
                () => describeArrangement(song),
                { warmup: 1, samples: tier.tracks >= 500 ? 3 : 5, maxTotalMs: 5_000, inspect: payloadStats },
            ),
        );

        const targetTrack = song.tracks[0]!;
        const refSet = new Set(song.tracks.map((t) => t.ref));
        const players: Players = {
            kindOf,
            instruments: () => song.tracks.map((t) => t.ref),
            whyNot: (node) => (refSet.has(node) ? null : `there is no node ${node}`),
            taken: (id) => refSet.has(id),
            whyNoLane: () => null,
            shared: () => ({ refused: 'not used' }),
            reaches: () => false,
            reach: () => undefined,
        };
        const musicEdit = `notes ${targetTrack.id} 1 C4:1 E4:1 G4:1 B4:1\nset ${targetTrack.id}.pan 0.2`;
        let mintCounter = 0;
        metrics.push(
            measureSync(
                { id: `agent.edit.planMusic.${tier.label}`, suite: 'agent', scale, label: 'splitMusic + planMusic (1-bar targeted edit)' },
                () => {
                    const split = splitMusic(musicEdit, song);
                    if ('refused' in split) throw new Error(split.refused);
                    const planned = planMusic(song, split.ops, players, (p) => `${p}-b${++mintCounter}`);
                    if ('refused' in planned) throw new Error(planned.refused);
                    return planned;
                },
                { warmup: 1, samples: 7, maxTotalMs: 4_000 },
            ),
        );
    }

    return metrics;
}

function gitInfo(): { gitSha: string; gitBranch: string } {
    const sha = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim() || 'unknown';
    const branch = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim() || 'unknown';
    return { gitSha: sha, gitBranch: branch };
}

function printSummaryTable(report: ScaleBenchReport): void {
    console.log(`\nOpenJammer Scale Benchmarks (${report.scaleMode}) · ${report.gitBranch}@${report.gitSha} · ${report.runtime} · ${report.cpuCount} CPUs`);
    console.log('='.repeat(118));
    for (const m of report.metrics) {
        const payload =
            m.payloadChars !== undefined
                ? ` | ${(m.payloadChars / 1024).toFixed(1)}k chars (~${m.estTokens} tok${m.truncated ? ' TRUNCATED>24k!' : ''})`
                : '';
        const extra =
            m.extra && Object.keys(m.extra).length
                ? ` | ${Object.entries(m.extra)
                      .map(([k, v]) => `${k}=${v}`)
                      .join(' ')}`
                : '';
        console.log(
            `${m.suite.padEnd(8)} ${m.scale.padEnd(16)} ${m.label.padEnd(44)} p50=${m.p50Ms.toFixed(2).padStart(8)}ms  p95=${m.p95Ms.toFixed(2).padStart(8)}ms  max=${m.maxMs.toFixed(2).padStart(8)}ms${payload}${extra}`,
        );
    }
    console.log('='.repeat(118));
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const suiteArg = args.find((a) => a.startsWith('--suite='))?.split('=')[1] ?? 'all';
    const scaleRaw = args.find((a) => a.startsWith('--scale='))?.split('=')[1] ?? 'full';
    if (scaleRaw !== 'quick' && scaleRaw !== 'full') {
        throw new Error(`Invalid --scale=${scaleRaw} (expected quick or full)`);
    }
    const scaleArg: 'quick' | 'full' = scaleRaw;
    const outArg = args.find((a) => a.startsWith('--out='))?.split('=')[1] ?? 'perf-results/scale-bench.json';
    const includeCliff = args.includes('--include-cliff');
    if (args.includes('--quiet')) streamProgress = false;

    const suites: SuiteName[] =
        suiteArg === 'all'
            ? ['timeline', 'graph', 'search', 'agent']
            : (suiteArg.split(',') as SuiteName[]);
    const full = scaleArg === 'full';

    const metrics: BenchMetric[] = [];
    for (const suite of suites) {
        if (suite === 'timeline') metrics.push(...runTimelineSuite(full));
        else if (suite === 'graph') metrics.push(...runGraphSuite(full));
        else if (suite === 'search') metrics.push(...runSearchSuite(full));
        else if (suite === 'agent') metrics.push(...runAgentSuite(full, includeCliff));
        else throw new Error(`Unknown suite: ${suite}`);
    }

    const { gitSha, gitBranch } = gitInfo();
    const report: ScaleBenchReport = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        gitSha,
        gitBranch,
        runtime: `bun ${Bun.version}`,
        cpuCount: cpus().length,
        scaleMode: full ? 'full' : 'quick',
        metrics,
    };

    printSummaryTable(report);
    await mkdir(dirname(outArg), { recursive: true });
    await writeFile(outArg, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Saved JSON report to ${outArg}`);
}

if (import.meta.main) {
    await main();
}
