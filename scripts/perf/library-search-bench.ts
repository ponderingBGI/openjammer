/**
 * Deterministic Huge Music Library & Semantic Search benchmark harness.
 *
 * Benchmarks `shelfRows` (cold & warm), `searched` (lexical + tag + BPM + key),
 * `tagChoices` (facet aggregation), `Meanings.hold` (embedding indexing), and
 * `Meanings.near` (semantic cosine search) across configurable library sizes
 * (default: 10k, 50k, 100k items). Emits structured `openjammer.perf.library.v1`
 * JSON plus a Markdown table.
 *
 * Usage:
 *   bun scripts/perf/library-search-bench.ts [--quick] [--sizes 10000,50000,100000] [--json out.json]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Table, Thing } from '../../src/ai/meaning/words';
import type { Folder, FolderSound } from '../../src/store/folderStore';

// Polyfill localStorage for headless Bun execution before importing store-backed modules.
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

const GENRES = ['Deep House', 'Lo-Fi Beats', 'Techno', 'Ambient', 'Drum and Bass', 'Synthwave', 'Trap', 'Jazz', 'Orchestral', 'Funk'] as const;
const INSTRUMENTS = ['Kick', 'Snare', 'HiHat', 'Bass', 'Pad', 'Lead', 'Pluck', 'Piano', 'Strings', 'Brass', 'Vocal', 'Perc', 'FX', 'Guitar'] as const;
const ADJECTIVES = ['Warm', 'Dark', 'Punchy', 'Analog', 'Dusty', 'Crisp', 'Lush', 'Sub', 'Gritty', 'Airy', 'Dry', 'Wet', 'Vintage', 'Modern'] as const;
const KEYS = ['Am', 'Cm', 'Dm', 'Em', 'Fm', 'Gm', 'C', 'D', 'F', 'G', 'Bb', 'Eb'] as const;
const BPMS = [78, 85, 92, 100, 110, 120, 124, 128, 135, 140, 170, 174] as const;

const LEXICAL_QUERIES = [
    { words: 'warm bass 120-128 Am', tags: [] as string[] },
    { words: 'dark pad ambient', tags: [] as string[] },
    { words: 'punchy kick #techno', tags: [] as string[] },
    { words: 'dusty piano loop', tags: ['lo-fi beats'] },
    { words: 'crisp snare 170-175', tags: [] as string[] },
];

const SEMANTIC_QUERIES = [
    'warm analog bass',
    'dark ambient pad',
    'punchy club kick',
    'dusty jazz piano',
    'bright orchestral strings',
] as const;

function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function round2(v: number): number {
    return Math.round(v * 100) / 100;
}

export interface PercentileStats {
    p50: number;
    p95: number;
    p99: number;
    max: number;
    mean: number;
}

function summarize(samplesMs: readonly number[]): PercentileStats {
    const sorted = [...samplesMs].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.round((sorted.length - 1) * q))] ?? 0;
    const mean = sorted.reduce((acc, v) => acc + v, 0) / Math.max(1, sorted.length);
    return {
        p50: round2(at(0.5)),
        p95: round2(at(0.95)),
        p99: round2(at(0.99)),
        max: round2(at(1)),
        mean: round2(mean),
    };
}

/** Deterministic 128-dim int8 quantized table matching `bekko-static-embedding-v1` layout. */
export function makeSyntheticMeaningTable(extraVocab = 2000): Table {
    const rng = mulberry32(42);
    const dims = 128;
    const vocab = new Set<string>();
    for (const list of [GENRES, INSTRUMENTS, ADJECTIVES, KEYS]) {
        for (const phrase of list) {
            for (const word of phrase.toLowerCase().split(/\s+/)) vocab.add(word);
        }
    }
    for (const extra of ['loop', 'loops', 'hit', 'oneshot', 'drum', 'drums', 'chord', 'chords', 'melody', 'groove', 'heavy', 'soft', 'bright', 'mellow', 'acoustic', 'electric', 'club', 'chill']) {
        vocab.add(extra);
    }
    for (let i = 0; i < extraVocab; i++) vocab.add(`w${i}`);
    const words = [...vocab];
    const pieces = new Map(words.map((word, index) => [word, index]));
    const rows = new Int8Array(words.length * dims);
    const scales = new Float32Array(words.length);
    for (let i = 0; i < words.length; i++) {
        scales[i] = 0.01 + rng() * 0.05;
        for (let d = 0; d < dims; d++) rows[i * dims + d] = Math.floor((rng() * 2 - 1) * 127);
    }
    return { pieces, rows, scales, dims };
}

/** Deterministic synthetic sample vault with realistic paths, BPM, key, and duration metadata. */
export function makeSyntheticFolders(count: number): Folder[] {
    const rng = mulberry32(1337);
    const sounds: FolderSound[] = new Array<FolderSound>(count);
    for (let i = 0; i < count; i++) {
        const genre = GENRES[Math.floor(rng() * GENRES.length)]!;
        const inst = INSTRUMENTS[Math.floor(rng() * INSTRUMENTS.length)]!;
        const adj = ADJECTIVES[Math.floor(rng() * ADJECTIVES.length)]!;
        const key = KEYS[Math.floor(rng() * KEYS.length)]!;
        const bpm = BPMS[Math.floor(rng() * BPMS.length)]!;
        const isLoop = i % 3 === 0;
        sounds[i] = {
            path: `${genre}/${inst}/${adj}_${inst}_${isLoop ? 'Loop' : 'Hit'}_${bpm}bpm_${key}_${i}.wav`,
            size: 100_000 + (i % 500_000),
            modified: 1_700_000_000_000 + i * 1000,
            seconds: isLoop ? (240 / bpm) * 2 : 0.45,
            bpm,
            key,
        };
    }
    return [{ id: 'bench-vault', name: 'Sample Vault', place: { files: 'bench' }, sounds }];
}

export interface LibraryScenarioResult {
    items: number;
    shelfRows_cold_ms: number;
    shelfRows_warm_ms: number;
    searched_ms: PercentileStats;
    searched_last_hits: number;
    tagChoices_ms: number;
    tags_returned: number;
    meanings_hold_ms: number;
    meanings_near_ms: PercentileStats;
    heap_mib: number;
    rss_mib: number;
}

export interface LibraryBenchReport {
    schema: 'openjammer.perf.library.v1';
    sizes: number[];
    scenarios: LibraryScenarioResult[];
    metrics: Array<{
        scenario: string;
        metric: string;
        unit: string;
        direction: 'lower-is-better';
        value: number;
    }>;
}

export async function runLibraryBench(options: {
    sizes: readonly number[];
    searchIters?: number;
    semanticIters?: number;
}): Promise<LibraryBenchReport> {
    ensureHeadlessStorage();
    const [{ keyOf, shelfRows, searched, tagChoices }, { Meanings }] = await Promise.all([
        import('../../src/components/Library/shelf'),
        import('../../src/ai/meaning/words'),
    ]);

    const normalizedQueries = LEXICAL_QUERIES.map((q) => ({
        words: q.words,
        tags: q.tags.map(keyOf),
    }));
    const table = makeSyntheticMeaningTable();
    const searchIters = options.searchIters ?? 15;
    const scenarios: LibraryScenarioResult[] = [];
    const metrics: LibraryBenchReport['metrics'] = [];

    for (const count of options.sizes) {
        // Reset module-scoped `stood` sort cache so every size measures a true cold build.
        shelfRows([], [], {});
        const folders = makeSyntheticFolders(count);
        const tCold = performance.now();
        const rows = shelfRows([], folders, {});
        const shelfColdMs = performance.now() - tCold;

        const tWarm = performance.now();
        shelfRows([], folders, {});
        const shelfWarmMs = performance.now() - tWarm;

        const searchSamples: number[] = [];
        let lastHits = 0;
        for (let iter = 0; iter < searchIters; iter++) {
            const q = normalizedQueries[iter % normalizedQueries.length]!;
            const t0 = performance.now();
            const hits = searched(rows, q);
            searchSamples.push(performance.now() - t0);
            lastHits = hits.length;
        }

        const tTags = performance.now();
        const tags = tagChoices(rows, [], new Set());
        const tagMs = performance.now() - tTags;

        const things: Thing[] = rows.map((row) => ({ id: row.id, says: [row.name, ...row.tags] }));
        const meanings = new Meanings(table);
        const tHold = performance.now();
        meanings.hold(things);
        const holdMs = performance.now() - tHold;

        const semIters = options.semanticIters ?? (count <= 50_000 ? 10 : 5);
        const semSamples: number[] = [];
        for (let iter = 0; iter < semIters; iter++) {
            const q = SEMANTIC_QUERIES[iter % SEMANTIC_QUERIES.length]!;
            const t0 = performance.now();
            meanings.near(q);
            semSamples.push(performance.now() - t0);
        }

        const mem = process.memoryUsage();
        const searchedStats = summarize(searchSamples);
        const semStats = summarize(semSamples);
        const scenario: LibraryScenarioResult = {
            items: count,
            shelfRows_cold_ms: round2(shelfColdMs),
            shelfRows_warm_ms: round2(shelfWarmMs),
            searched_ms: searchedStats,
            searched_last_hits: lastHits,
            tagChoices_ms: round2(tagMs),
            tags_returned: tags.length,
            meanings_hold_ms: round2(holdMs),
            meanings_near_ms: semStats,
            heap_mib: round2(mem.heapUsed / (1024 * 1024)),
            rss_mib: round2(mem.rss / (1024 * 1024)),
        };
        scenarios.push(scenario);

        const label = `${count} items`;
        metrics.push(
            { scenario: label, metric: 'shelfRows.cold', unit: 'ms', direction: 'lower-is-better', value: scenario.shelfRows_cold_ms },
            { scenario: label, metric: 'shelfRows.warm', unit: 'ms', direction: 'lower-is-better', value: scenario.shelfRows_warm_ms },
            { scenario: label, metric: 'searched.p50', unit: 'ms', direction: 'lower-is-better', value: scenario.searched_ms.p50 },
            { scenario: label, metric: 'searched.p95', unit: 'ms', direction: 'lower-is-better', value: scenario.searched_ms.p95 },
            { scenario: label, metric: 'tagChoices', unit: 'ms', direction: 'lower-is-better', value: scenario.tagChoices_ms },
            { scenario: label, metric: 'meanings.hold', unit: 'ms', direction: 'lower-is-better', value: scenario.meanings_hold_ms },
            { scenario: label, metric: 'meanings.near_p50', unit: 'ms', direction: 'lower-is-better', value: scenario.meanings_near_ms.p50 },
            { scenario: label, metric: 'meanings.near_p95', unit: 'ms', direction: 'lower-is-better', value: scenario.meanings_near_ms.p95 },
            { scenario: label, metric: 'memory.rss', unit: 'MiB', direction: 'lower-is-better', value: scenario.rss_mib },
        );
    }

    return {
        schema: 'openjammer.perf.library.v1',
        sizes: [...options.sizes],
        scenarios,
        metrics,
    };
}

export function formatLibraryMarkdown(report: LibraryBenchReport): string {
    const lines = [
        '# OpenJammer Music Library & Semantic Search Scorecard',
        '',
        '| Items | shelfRows cold / warm (ms) | searched p50 / p95 (ms) | tagChoices (ms) | Meanings.hold (ms) | Meanings.near p50 / p95 (ms) | RSS (MiB) |',
        '|---:|---:|---:|---:|---:|---:|---:|',
    ];
    for (const s of report.scenarios) {
        lines.push(
            `| ${s.items} | ${s.shelfRows_cold_ms} / ${s.shelfRows_warm_ms} | ${s.searched_ms.p50} / ${s.searched_ms.p95} | ${s.tagChoices_ms} | ${s.meanings_hold_ms} | ${s.meanings_near_ms.p50} / ${s.meanings_near_ms.p95} | ${s.rss_mib} |`,
        );
    }
    return `${lines.join('\n')}\n`;
}

export function parsePositiveIntList(raw: string, flag: string): number[] {
    const values = raw
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
            if (!/^\d+$/.test(part)) throw new Error(`${flag} expects positive integers, got '${part}'`);
            const n = Number(part);
            if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${flag} expects positive integers, got '${part}'`);
            return n;
        });
    if (values.length === 0) throw new Error(`${flag} requires at least one positive integer`);
    return values;
}

export function parseRequiredPath(raw: string | undefined, flag: string): string {
    if (!raw || raw.trim() === '' || raw.startsWith('-')) {
        throw new Error(`${flag} requires a file path`);
    }
    return raw;
}

if (import.meta.main) {
    const argv = process.argv.slice(2);
    let sizes = [10_000, 50_000, 100_000];
    let jsonOut: string | null = null;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '--quick') sizes = [2_000, 10_000];
        else if (arg === '--sizes') sizes = parsePositiveIntList(argv[++i] ?? '', '--sizes');
        else if (arg === '--json') jsonOut = parseRequiredPath(argv[++i], '--json');
        else if (arg === '--help' || arg === '-h') {
            console.log('Usage: bun scripts/perf/library-search-bench.ts [--quick] [--sizes 10000,50000,100000] [--json out.json]');
            process.exit(0);
        }
    }

    const report = await runLibraryBench({ sizes });
    if (jsonOut) {
        mkdirSync(dirname(jsonOut), { recursive: true });
        writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
    }
    process.stdout.write(formatLibraryMarkdown(report));
}
