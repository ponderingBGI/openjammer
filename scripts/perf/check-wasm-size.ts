/**
 * WASM binary size budget checker and section breakdown analyzer for `oj-web`.
 *
 * Enforces the `oj-web` WebAssembly size budget from `core/oj/tests/web.rs`
 * (raw < 1,800,000 bytes, gzipped < 660,000 bytes), parses standard & custom
 * WASM sections directly in pure TypeScript with zero external tools, and emits
 * structured `openjammer.perf.wasm-size.v1` JSON (compatible with
 * `scripts/perf/core-diff.ts`) plus a Markdown breakdown table.
 *
 * Usage:
 *   bun scripts/perf/check-wasm-size.ts [--wasm path/to/oj_web.wasm] [--build] \
 *     [--max-raw 1800000] [--max-gzip 660000] [--json out.json]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Default size limits matching `core/oj/tests/web.rs`. */
export const DEFAULT_MAX_RAW_BYTES = 1_800_000;
export const DEFAULT_MAX_GZIP_BYTES = 660_000;

const SECTION_NAMES: Readonly<Record<number, string>> = {
    0: 'custom',
    1: 'type',
    2: 'import',
    3: 'function',
    4: 'table',
    5: 'memory',
    6: 'global',
    7: 'export',
    8: 'start',
    9: 'element',
    10: 'code',
    11: 'data',
    12: 'data_count',
};

export interface WasmSection {
    id: number;
    name: string;
    bytes: number;
}

export interface WasmSizeReport {
    schema: 'openjammer.perf.wasm-size.v1';
    path: string;
    raw_bytes: number;
    gzip_bytes: number;
    max_raw_bytes: number;
    max_gzip_bytes: number;
    raw_headroom_bytes: number;
    gzip_headroom_bytes: number;
    ok: boolean;
    sections: WasmSection[];
    metrics: Array<{
        scenario: string;
        metric: string;
        unit: string;
        direction: 'lower-is-better';
        value: number;
    }>;
}

function readVarUint32(bytes: Uint8Array, offset: number): { value: number; next: number } {
    let result = 0;
    let shift = 0;
    let pos = offset;
    while (pos < bytes.length) {
        const b = bytes[pos++]!;
        result |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) return { value: result >>> 0, next: pos };
        shift += 7;
        if (shift > 35) throw new Error(`Invalid LEB128 varuint32 at byte ${offset}`);
    }
    throw new Error(`Truncated LEB128 varuint32 at byte ${offset}`);
}

/** Parse top-level WebAssembly binary sections (magic `\0asm` + version 1). */
export function parseWasmSections(bytes: Uint8Array): WasmSection[] {
    if (
        bytes.length < 8 ||
        bytes[0] !== 0x00 ||
        bytes[1] !== 0x61 ||
        bytes[2] !== 0x73 ||
        bytes[3] !== 0x6d
    ) {
        throw new Error('Input is not a valid WebAssembly binary (missing \\0asm magic)');
    }
    const sections: WasmSection[] = [];
    let pos = 8;
    while (pos < bytes.length) {
        const id = bytes[pos++]!;
        const { value: size, next } = readVarUint32(bytes, pos);
        pos = next;
        if (pos + size > bytes.length) {
            throw new Error(`Truncated WASM section ${id} at byte ${pos} (declared ${size} bytes)`);
        }
        let name = SECTION_NAMES[id] ?? `section_${id}`;
        if (id === 0 && size > 0) {
            try {
                const { value: nameLen, next: nameStart } = readVarUint32(bytes, pos);
                if (nameStart + nameLen <= pos + size) {
                    const customName = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));
                    name = `custom:${customName}`;
                }
            } catch {
                name = 'custom';
            }
        }
        sections.push({ id, name, bytes: size });
        pos += size;
    }
    return sections;
}

/** Analyze raw size, gzipped size, section breakdown, and budget status for a WASM binary. */
export function analyzeWasmBytes(
    bytes: Uint8Array,
    path: string,
    maxRawBytes = DEFAULT_MAX_RAW_BYTES,
    maxGzipBytes = DEFAULT_MAX_GZIP_BYTES,
): WasmSizeReport {
    const sections = parseWasmSections(bytes);
    const rawBytes = bytes.byteLength;
    const gzipBytes = gzipSync(bytes, { level: 9 }).byteLength;
    const rawHeadroom = maxRawBytes - rawBytes;
    const gzipHeadroom = maxGzipBytes - gzipBytes;
    const ok = rawBytes < maxRawBytes && gzipBytes < maxGzipBytes;

    const bySection = new Map<string, number>();
    for (const s of sections) {
        bySection.set(s.name, (bySection.get(s.name) ?? 0) + s.bytes);
    }
    const aggregated = [...bySection.entries()]
        .map(([name, size]) => ({
            id: sections.find((s) => s.name === name)?.id ?? -1,
            name,
            bytes: size,
        }))
        .sort((a, b) => b.bytes - a.bytes);

    const metrics: WasmSizeReport['metrics'] = [
        { scenario: 'oj-web.wasm', metric: 'raw_bytes', unit: 'B', direction: 'lower-is-better', value: rawBytes },
        { scenario: 'oj-web.wasm', metric: 'gzip_bytes', unit: 'B', direction: 'lower-is-better', value: gzipBytes },
    ];
    for (const s of aggregated.slice(0, 6)) {
        metrics.push({
            scenario: 'oj-web.wasm',
            metric: `section.${s.name}`,
            unit: 'B',
            direction: 'lower-is-better',
            value: s.bytes,
        });
    }

    return {
        schema: 'openjammer.perf.wasm-size.v1',
        path,
        raw_bytes: rawBytes,
        gzip_bytes: gzipBytes,
        max_raw_bytes: maxRawBytes,
        max_gzip_bytes: maxGzipBytes,
        raw_headroom_bytes: rawHeadroom,
        gzip_headroom_bytes: gzipHeadroom,
        ok,
        sections: aggregated,
        metrics,
    };
}

export function formatWasmSizeMarkdown(report: WasmSizeReport): string {
    const status = report.ok ? 'PASS' : 'OVER BUDGET';
    const rawPct = ((report.raw_bytes / report.max_raw_bytes) * 100).toFixed(1);
    const gzPct = ((report.gzip_bytes / report.max_gzip_bytes) * 100).toFixed(1);
    const lines = [
        `# oj-web WASM Size Budget (${status})`,
        '',
        `- Binary: \`${report.path}\``,
        `- Raw: **${report.raw_bytes.toLocaleString()} B** / ${report.max_raw_bytes.toLocaleString()} B (${rawPct}%, headroom: ${report.raw_headroom_bytes.toLocaleString()} B)`,
        `- Gzip (level 9): **${report.gzip_bytes.toLocaleString()} B** / ${report.max_gzip_bytes.toLocaleString()} B (${gzPct}%, headroom: ${report.gzip_headroom_bytes.toLocaleString()} B)`,
        '',
        '| Section | Bytes | Share % |',
        '|---|---:|---:|',
    ];
    for (const s of report.sections) {
        const share = report.raw_bytes > 0 ? ((s.bytes / report.raw_bytes) * 100).toFixed(2) : '0.00';
        lines.push(`| \`${s.name}\` | ${s.bytes.toLocaleString()} | ${share}% |`);
    }
    return `${lines.join('\n')}\n`;
}

export function parsePositiveInt(raw: string | undefined, flag: string): number {
    if (!raw || !/^\d+$/.test(raw.trim())) {
        throw new Error(`${flag} expects a positive integer, got '${raw ?? ''}'`);
    }
    const n = Number(raw.trim());
    if (!Number.isSafeInteger(n) || n <= 0) {
        throw new Error(`${flag} expects a positive integer, got '${raw}'`);
    }
    return n;
}

export function parseRequiredPath(raw: string | undefined, flag: string): string {
    if (!raw || raw.trim() === '' || raw.startsWith('-')) {
        throw new Error(`${flag} requires a file path`);
    }
    return raw;
}

if (import.meta.main) {
    const rootDir = resolve(import.meta.dir, '..', '..');
    const argv = process.argv.slice(2);
    let wasmPath: string | null = null;
    let shouldBuild = false;
    let maxRaw = DEFAULT_MAX_RAW_BYTES;
    let maxGzip = DEFAULT_MAX_GZIP_BYTES;
    let jsonOut: string | null = null;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '--wasm') wasmPath = resolve(parseRequiredPath(argv[++i], '--wasm'));
        else if (arg === '--build') shouldBuild = true;
        else if (arg === '--max-raw') maxRaw = parsePositiveInt(argv[++i], '--max-raw');
        else if (arg === '--max-gzip') maxGzip = parsePositiveInt(argv[++i], '--max-gzip');
        else if (arg === '--json') jsonOut = resolve(parseRequiredPath(argv[++i], '--json'));
        else if (arg === '--help' || arg === '-h') {
            console.log(
                'Usage: bun scripts/perf/check-wasm-size.ts [--wasm path] [--build] [--max-raw 1800000] [--max-gzip 660000] [--json out.json]',
            );
            process.exit(0);
        } else {
            throw new Error(`unknown argument: ${arg}`);
        }
    }

    const targetDir = process.env.CARGO_TARGET_DIR
        ? resolve(process.env.CARGO_TARGET_DIR)
        : join(rootDir, 'core', 'target', 'web');
    const defaultBuiltPath = join(targetDir, 'wasm32-unknown-unknown', 'release', 'oj_web.wasm');
    const publicCoreWeb = join(rootDir, 'public', 'core-web', 'oj_web.wasm');

    if (shouldBuild) {
        const proc = Bun.spawnSync(
            [
                'cargo',
                'build',
                '--release',
                '--locked',
                '-p',
                'oj-web',
                '--target',
                'wasm32-unknown-unknown',
                '--target-dir',
                targetDir,
            ],
            { cwd: join(rootDir, 'core'), stdout: 'inherit', stderr: 'inherit' },
        );
        if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1);
    }

    const resolvedPath = wasmPath ?? (existsSync(defaultBuiltPath) ? defaultBuiltPath : publicCoreWeb);
    if (!existsSync(resolvedPath)) {
        console.error(
            `WASM binary not found at ${resolvedPath}. Pass --build or --wasm <path/to/oj_web.wasm>.`,
        );
        process.exit(2);
    }

    const bytes = new Uint8Array(readFileSync(resolvedPath));
    const report = analyzeWasmBytes(bytes, resolvedPath, maxRaw, maxGzip);
    if (jsonOut) {
        mkdirSync(dirname(jsonOut), { recursive: true });
        writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
    }
    process.stdout.write(formatWasmSizeMarkdown(report));
    if (!report.ok) process.exit(1);
}
