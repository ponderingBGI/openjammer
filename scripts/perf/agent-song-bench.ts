/**
 * Deterministic Headless Agent Loop & Huge Song benchmark harness.
 *
 * Measures `docFromLines`, `printPatch` (`look patch`), `printMusic` (`look song`
 * full and 4-bar slice), `planMusic` (1-line targeted edit), and `whatIsWrong`
 * (validation after edit) on synthetic 10 -> 100 -> 500 -> 1,000-track songs,
 * including both latency (ms) and output payload size (KB / estimated tokens).
 *
 * Emits structured `openjammer.perf.agent.v1` JSON plus a Markdown scorecard
 * table.
 *
 * Usage:
 *   bun scripts/perf/agent-song-bench.ts [--quick] [--tracks 10,100,500] [--notes-per-track 64] [--json out.json]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { MusicOp, Players } from '../../src/ai/ask/music';
import type { Arrangement, ArrangementTrack, Source } from '../../src/song/types';

function ensureHeadlessStorage(): void {
    if (typeof globalThis.localStorage !== 'undefined') return;
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
            store.set(key, String(value));
        },
        removeItem: (key: string) => {
            store.delete(key);
        },
        clear: () => {
            store.clear();
        },
        key: (index: number) => [...store.keys()][index] ?? null,
        get length() {
            return store.size;
        },
    };
}

function round2(v: number): number {
    return Math.round(v * 100) / 100;
}

/** Deterministic huge patch + Arrangement song generator with balanced mix tree. */
export function makeSyntheticHugeSong(trackCount: number, notesPerTrack: number): { lines: string[]; song: Arrangement } {
    const ppq = 960;
    const barTicks = ppq * 4;
    const bars = Math.max(8, Math.ceil(notesPerTrack / 4));
    const songTicks = bars * barTicks;

    const lines: string[] = [`node transport ctl.transport autoplay=0 bpm=120 loop=1 loop_to=${bars * 4}`];
    const sources: Record<string, Source> = {};
    const tracks: ArrangementTrack[] = [];
    const mixInputs: string[] = [];

    for (let i = 0; i < trackCount; i++) {
        const tid = `t${i}`;
        const iid = `inst${i}`;
        const kind = i % 3 === 0 ? 'instrument.synth' : i % 3 === 1 ? 'instrument.piano' : 'instrument.bass';
        lines.push(`node ${tid} timeline.track`);
        lines.push(`node ${iid} ${kind} level=0.7`);
        lines.push(`node ${tid}-pan audio.pan`);
        lines.push(`node ${tid}-gain audio.gain glide=0.01`);
        lines.push(`wire transport.beat -> ${tid}.clock`);
        lines.push(`wire ${tid}.notes -> ${iid}.notes`);
        lines.push(`wire ${iid}.audio -> ${tid}-pan.audio`);
        lines.push(`wire ${tid}-pan.audio -> ${tid}-gain.audio`);
        lines.push(`wire ${tid}.pan -> ${tid}-pan.pan`);
        lines.push(`wire ${tid}.level -> ${tid}-gain.gain`);
        mixInputs.push(`${tid}-gain`);

        const srcId = `${tid}-midi`;
        const notes = [];
        for (let k = 0; k < notesPerTrack; k++) {
            notes.push({
                id: `${srcId}.n${k}`,
                tick: k * 960,
                durTick: 480,
                pitch: 48 + ((i * 3 + k * 5) % 36),
                vel: 80 + (k % 30),
            });
        }
        sources[srcId] = { id: srcId, kind: 'midi', name: `Track_${i}`, lengthTick: songTicks, notes };
        tracks.push({
            id: tid,
            name: `Track_${i}`,
            ref: tid,
            clips: [{ id: `${tid}-clip`, sourceId: srcId, startTick: 0, lengthTick: songTicks, sourceStart: 0 }],
        });
    }

    let mixIdx = 0;
    let layer = mixInputs;
    while (layer.length > 1) {
        const next: string[] = [];
        for (let i = 0; i < layer.length; i += 2) {
            const a = layer[i]!;
            const b = layer[i + 1];
            if (b) {
                const mid = `mx${mixIdx++}`;
                lines.push(`node ${mid} audio.mix`);
                lines.push(`wire ${a}.audio -> ${mid}.a`);
                lines.push(`wire ${b}.audio -> ${mid}.b`);
                next.push(mid);
            } else {
                next.push(a);
            }
        }
        layer = next;
    }

    lines.push('node out audio.out');
    if (layer[0]) lines.push(`wire ${layer[0]}.audio -> out.audio`);

    const song: Arrangement = {
        name: `Bench_${trackCount}`,
        tempoBpm: 120,
        ppq,
        timeSignature: [4, 4],
        sources,
        tracks,
        locations: [
            { id: 'loc1', name: 'Intro', kind: 'section', startTick: 0, endTick: 8 * barTicks },
            { id: 'loc2', name: 'Verse', kind: 'section', startTick: 8 * barTicks, endTick: Math.max(16, bars) * barTicks },
        ],
        graph: { nodes: [], connections: [] },
    };
    return { lines, song };
}

export interface AgentScenarioResult {
    tracks: number;
    notes_per_track: number;
    total_notes: number;
    docFromLines_ms: number;
    printPatch_ms: number;
    printPatch_kb: number;
    printPatch_est_tokens: number;
    printMusic_all_ms: number | null;
    printMusic_all_kb: number | null;
    printMusic_all_est_tokens: number | null;
    printMusic_4bars_ms: number;
    printMusic_4bars_kb: number;
    printMusic_4bars_est_tokens: number;
    planMusic_1line_ms: number;
    planMusic_ok: boolean;
    whatIsWrong_1track_ms: number;
    whatIsWrong_issues: number;
}

export interface AgentBenchReport {
    schema: 'openjammer.perf.agent.v1';
    scenarios: AgentScenarioResult[];
    metrics: Array<{
        scenario: string;
        metric: string;
        unit: string;
        direction: 'lower-is-better';
        value: number;
    }>;
}

export async function runAgentBench(options: {
    tracks: readonly number[];
    notesPerTrack: number;
    skipFullPrintOverTracks?: number;
}): Promise<AgentBenchReport> {
    ensureHeadlessStorage();
    const [{ docFromLines }, { printPatch }, { printMusic, parseMusic, planMusic }, { whatIsWrong }] = await Promise.all([
        import('../../src/core/protocol'),
        import('../../src/ai/ask/patchText'),
        import('../../src/ai/ask/music'),
        import('../../src/ai/ask/wrong'),
    ]);

    const scenarios: AgentScenarioResult[] = [];
    const metrics: AgentBenchReport['metrics'] = [];

    for (const trackCount of options.tracks) {
        const { lines, song } = makeSyntheticHugeSong(trackCount, options.notesPerTrack);
        const totalNotes = trackCount * options.notesPerTrack;

        const tDoc = performance.now();
        const doc = docFromLines(lines);
        const docMs = performance.now() - tDoc;

        const tPatch = performance.now();
        const patchStr = printPatch({ patch: doc });
        const patchMs = performance.now() - tPatch;

        let songAllMs: number | null = null;
        let songAllStr: string | null = null;
        const skipFull = options.skipFullPrintOverTracks !== undefined && trackCount > options.skipFullPrintOverTracks;
        if (!skipFull) {
            const tAll = performance.now();
            songAllStr = printMusic(song, true, () => 'instrument.synth');
            songAllMs = performance.now() - tAll;
        }

        const tSlice = performance.now();
        const songSliceStr = printMusic(song, true, () => 'instrument.synth', new Map(), [1, 4]);
        const songSliceMs = performance.now() - tSlice;

        const parsed = parseMusic('notes Track_0 1 C4 E4 G4 B4');
        const ops: MusicOp[] = typeof parsed === 'string' ? [] : [parsed];
        const trackIds = new Set(song.tracks.map((t) => t.id!));
        const players: Players = {
            whyNot: () => null,
            instruments: () => song.tracks.map((t) => t.ref),
            taken: (id) => trackIds.has(id),
            whyNoLane: () => null,
            reaches: () => true,
            shared: (kind) => ({ voice: kind }),
            kindOf: () => 'instrument.synth',
            reach: () => undefined,
        };
        let mintN = 0;
        const tPlan = performance.now();
        const planned = planMusic(song, ops, players, (p) => `${p}_m${++mintN}`);
        const planMs = performance.now() - tPlan;
        const planOk = !('refused' in planned);

        const afterSong = 'after' in planned ? planned.after : song;
        const tWrong = performance.now();
        const issues = whatIsWrong(song, afterSong, [{ track: 't0', start: 0, end: 3840 }], {
            pitched: () => true,
            reach: () => undefined,
            keyName: (k: number) => `N${k}`,
            called: (t: ArrangementTrack) => t.name ?? t.id ?? 'track',
        });
        const wrongMs = performance.now() - tWrong;

        const scenario: AgentScenarioResult = {
            tracks: trackCount,
            notes_per_track: options.notesPerTrack,
            total_notes: totalNotes,
            docFromLines_ms: round2(docMs),
            printPatch_ms: round2(patchMs),
            printPatch_kb: round2(patchStr.length / 1024),
            printPatch_est_tokens: Math.round(patchStr.length / 4),
            printMusic_all_ms: songAllMs === null ? null : round2(songAllMs),
            printMusic_all_kb: songAllStr === null ? null : round2(songAllStr.length / 1024),
            printMusic_all_est_tokens: songAllStr === null ? null : Math.round(songAllStr.length / 4),
            printMusic_4bars_ms: round2(songSliceMs),
            printMusic_4bars_kb: round2(songSliceStr.length / 1024),
            printMusic_4bars_est_tokens: Math.round(songSliceStr.length / 4),
            planMusic_1line_ms: round2(planMs),
            planMusic_ok: planOk,
            whatIsWrong_1track_ms: round2(wrongMs),
            whatIsWrong_issues: issues.length,
        };
        scenarios.push(scenario);

        const label = `${trackCount} tracks`;
        metrics.push(
            { scenario: label, metric: 'docFromLines', unit: 'ms', direction: 'lower-is-better', value: scenario.docFromLines_ms },
            { scenario: label, metric: 'printPatch.ms', unit: 'ms', direction: 'lower-is-better', value: scenario.printPatch_ms },
            { scenario: label, metric: 'printPatch.tokens', unit: 'tok', direction: 'lower-is-better', value: scenario.printPatch_est_tokens },
            { scenario: label, metric: 'printMusic_4bars.ms', unit: 'ms', direction: 'lower-is-better', value: scenario.printMusic_4bars_ms },
            { scenario: label, metric: 'printMusic_4bars.tokens', unit: 'tok', direction: 'lower-is-better', value: scenario.printMusic_4bars_est_tokens },
            { scenario: label, metric: 'planMusic_1line.ms', unit: 'ms', direction: 'lower-is-better', value: scenario.planMusic_1line_ms },
            { scenario: label, metric: 'whatIsWrong.ms', unit: 'ms', direction: 'lower-is-better', value: scenario.whatIsWrong_1track_ms },
        );
        if (scenario.printMusic_all_ms !== null && scenario.printMusic_all_est_tokens !== null) {
            metrics.push(
                { scenario: label, metric: 'printMusic_all.ms', unit: 'ms', direction: 'lower-is-better', value: scenario.printMusic_all_ms },
                { scenario: label, metric: 'printMusic_all.tokens', unit: 'tok', direction: 'lower-is-better', value: scenario.printMusic_all_est_tokens },
            );
        }
    }

    return {
        schema: 'openjammer.perf.agent.v1',
        scenarios,
        metrics,
    };
}

export function formatAgentMarkdown(report: AgentBenchReport): string {
    const lines = [
        '# OpenJammer Agent Loop Huge-Song Scorecard',
        '',
        '| Tracks | Notes | printPatch (ms / tok) | printMusic all (ms / tok) | printMusic 4 bars (ms / tok) | planMusic 1-line (ms) | whatIsWrong (ms) |',
        '|---:|---:|---:|---:|---:|---:|---:|',
    ];
    for (const s of report.scenarios) {
        const allCell = s.printMusic_all_ms === null || s.printMusic_all_est_tokens === null
            ? 'skipped'
            : `${s.printMusic_all_ms}ms / ${s.printMusic_all_est_tokens}`;
        lines.push(
            `| ${s.tracks} | ${s.total_notes} | ${s.printPatch_ms}ms / ${s.printPatch_est_tokens} | ${allCell} | ${s.printMusic_4bars_ms}ms / ${s.printMusic_4bars_est_tokens} | ${s.planMusic_1line_ms}ms | ${s.whatIsWrong_1track_ms}ms |`,
        );
    }
    return `${lines.join('\n')}\n`;
}

export function parsePositiveInt(raw: string, flag: string): number {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) throw new Error(`${flag} expects a positive integer, got '${raw}'`);
    const n = Number(trimmed);
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${flag} expects a positive integer, got '${raw}'`);
    return n;
}

export function parsePositiveIntList(raw: string, flag: string): number[] {
    const parts = raw.split(',').map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0) throw new Error(`${flag} requires at least one positive integer`);
    return parts.map((part) => parsePositiveInt(part, flag));
}

export function parseRequiredPath(raw: string | undefined, flag: string): string {
    if (!raw || raw.trim() === '' || raw.startsWith('-')) {
        throw new Error(`${flag} requires a file path`);
    }
    return raw;
}

if (import.meta.main) {
    const argv = process.argv.slice(2);
    let tracks = [10, 100, 500];
    let notesPerTrack = 64;
    let jsonOut: string | null = null;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '--quick') {
            tracks = [10, 100];
            notesPerTrack = 32;
        } else if (arg === '--tracks') {
            tracks = parsePositiveIntList(argv[++i] ?? '', '--tracks');
        } else if (arg === '--notes-per-track') {
            notesPerTrack = parsePositiveInt(argv[++i] ?? '', '--notes-per-track');
        } else if (arg === '--json') {
            jsonOut = parseRequiredPath(argv[++i], '--json');
        } else if (arg === '--help' || arg === '-h') {
            console.log('Usage: bun scripts/perf/agent-song-bench.ts [--quick] [--tracks 10,100,500] [--notes-per-track 64] [--json out.json]');
            process.exit(0);
        }
    }

    const report = await runAgentBench({ tracks, notesPerTrack });
    if (jsonOut) {
        mkdirSync(dirname(jsonOut), { recursive: true });
        writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
    }
    process.stdout.write(formatAgentMarkdown(report));
}
