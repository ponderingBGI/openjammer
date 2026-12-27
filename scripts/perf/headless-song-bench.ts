#!/usr/bin/env bun
/**
 * Headless Cloud Song-Creation & Offline Render Workflow Benchmark (`oj` CLI).
 *
 * Exercises the exact end-to-end headless workflow an agent runs in a cloud
 * Linux container with no browser and no sound card:
 *   1. Author a deterministic multi-instrument `.oj` patch (10 / 50 / 100 voices)
 *   2. Run `oj check <patch>` (validation + diagnostics)
 *   3. Run `oj render <patch> --seconds N --out <wav>` (offline WAV synthesis)
 *   4. Verify valid, non-silent PCM WAV output and compute render realtime factor
 *
 * Usage:
 *   bun scripts/perf/headless-song-bench.ts [--voices=10,50,100] [--seconds=4] [--out=perf-results/headless-song.json]
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

export interface HeadlessVoiceTierResult {
    voices: number;
    nodes: number;
    wires: number;
    audioSeconds: number;
    patchWriteMs: number;
    checkMs: number;
    checkOk: boolean;
    renderMs: number;
    renderOk: boolean;
    realtimeFactor: number;
    wavBytes: number;
    rmsDb: number;
    peakDb: number;
    nonSilent: boolean;
    error?: string;
}

export interface HeadlessSongReport {
    schemaVersion: 1;
    generatedAt: string;
    gitSha: string;
    ojBinary: string;
    cpuCount: number;
    warmupMs: number;
    results: HeadlessVoiceTierResult[];
}

const round = (n: number, digits = 2): number => Number(n.toFixed(digits));

/** Generate a deterministic multi-voice polyphonic patch matching `oj bench` / `core-values.spec.ts`. */
export function buildHeadlessPatch(voices: number): { text: string; nodes: number; wires: number } {
    const lines: string[] = [];
    let nodes = 0;
    let wires = 0;
    for (let v = 0; v < voices; v++) {
        const freq = 55 * 2 ** (((v * 7) % 36) / 12);
        lines.push(`node o${v} audio.saw freq=${freq.toFixed(2)} level=${(0.4 / Math.max(1, Math.sqrt(voices))).toFixed(4)}`);
        lines.push(`node f${v} audio.lowpass cutoff=${400 + (v % 12) * 280}`);
        lines.push(`node g${v} audio.gain gain=0.85`);
        lines.push(`node m${v} audio.mix`);
        nodes += 4;
        lines.push(`wire o${v}.audio -> f${v}.audio`);
        lines.push(`wire f${v}.audio -> g${v}.audio`);
        lines.push(`wire g${v}.audio -> m${v}.a`);
        wires += 3;
        if (v > 0) {
            lines.push(`wire m${v - 1}.audio -> m${v}.b`);
            wires += 1;
        }
    }
    lines.push('node master audio.out');
    nodes += 1;
    if (voices > 0) {
        lines.push(`wire m${voices - 1}.audio -> master.audio`);
        wires += 1;
    }
    return { text: `${lines.join('\n')}\n`, nodes, wires };
}

/** Parse PCM 16-bit/24-bit/32-bit float WAV and compute RMS & peak in dBFS. */
export function analyzeWavBuffer(buf: Buffer): { rmsDb: number; peakDb: number; nonSilent: boolean } {
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
        return { rmsDb: -Infinity, peakDb: -Infinity, nonSilent: false };
    }
    let offset = 12;
    let audioFormat = 1;
    let bitsPerSample = 16;
    let dataStart = -1;
    let dataSize = 0;
    while (offset + 8 <= buf.length) {
        const id = buf.toString('ascii', offset, offset + 4);
        const size = buf.readUInt32LE(offset + 4);
        if (id === 'fmt ') {
            audioFormat = buf.readUInt16LE(offset + 8);
            bitsPerSample = buf.readUInt16LE(offset + 22);
        } else if (id === 'data') {
            dataStart = offset + 8;
            dataSize = Math.min(size, buf.length - dataStart);
            break;
        }
        offset += 8 + size + (size % 2);
    }
    if (dataStart < 0 || dataSize <= 0) return { rmsDb: -Infinity, peakDb: -Infinity, nonSilent: false };

    let sumSq = 0;
    let peak = 0;
    let count = 0;

    if (audioFormat === 3 && bitsPerSample === 32) {
        for (let i = dataStart; i + 4 <= dataStart + dataSize; i += 4) {
            const s = buf.readFloatLE(i);
            const abs = Math.abs(s);
            if (abs > peak) peak = abs;
            sumSq += s * s;
            count++;
        }
    } else if (bitsPerSample === 24) {
        for (let i = dataStart; i + 3 <= dataStart + dataSize; i += 3) {
            let v = buf[i]! | (buf[i + 1]! << 8) | (buf[i + 2]! << 16);
            if (v & 0x800000) v |= ~0xffffff;
            const s = v / 8_388_608;
            const abs = Math.abs(s);
            if (abs > peak) peak = abs;
            sumSq += s * s;
            count++;
        }
    } else {
        for (let i = dataStart; i + 2 <= dataStart + dataSize; i += 2) {
            const s = buf.readInt16LE(i) / 32_768;
            const abs = Math.abs(s);
            if (abs > peak) peak = abs;
            sumSq += s * s;
            count++;
        }
    }

    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    const toDb = (x: number) => (x > 1e-9 ? round(20 * Math.log10(x), 2) : -120);
    return { rmsDb: toDb(rms), peakDb: toDb(peak), nonSilent: rms > 1e-4 };
}

function findOjBinary(repoRoot: string): string | null {
    const candidates = [
        process.env.OJ_BIN ? resolve(process.env.OJ_BIN) : undefined,
        process.env.CARGO_TARGET_DIR ? join(resolve(repoRoot, 'core', process.env.CARGO_TARGET_DIR), 'release', 'oj') : undefined,
        process.env.CARGO_TARGET_DIR ? join(resolve(repoRoot, 'core', process.env.CARGO_TARGET_DIR), 'debug', 'oj') : undefined,
        join(repoRoot, 'core', 'target', 'release', 'oj'),
        join(repoRoot, 'core', 'target', 'debug', 'oj'),
    ].filter((p): p is string => Boolean(p));
    const found = candidates.find((p) => existsSync(p));
    return found ? resolve(found) : null;
}

function parsePositiveIntList(raw: string, flag: string): number[] {
    const values = raw.split(',').map((s) => Number(s.trim()));
    if (!values.length || values.some((n) => !Number.isInteger(n) || n <= 0)) {
        throw new Error(`Invalid ${flag}=${raw}: expected comma-separated positive integers`);
    }
    return values;
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const voicesRaw = args.find((a) => a.startsWith('--voices='))?.split('=')[1] ?? '10,50,100';
    const secondsRaw = args.find((a) => a.startsWith('--seconds='))?.split('=')[1] ?? '4';
    const outPath = args.find((a) => a.startsWith('--out='))?.split('=')[1] ?? 'perf-results/headless-song.json';

    const voiceTiers = parsePositiveIntList(voicesRaw, '--voices');
    const audioSeconds = Number(secondsRaw);
    if (!Number.isFinite(audioSeconds) || audioSeconds <= 0) {
        throw new Error(`Invalid --seconds=${secondsRaw}: expected positive number`);
    }

    const repoRoot = resolve(import.meta.dir, '..', '..');
    const oj = findOjBinary(repoRoot);
    if (!oj) {
        console.error('No `oj` binary found. Set OJ_BIN or CARGO_TARGET_DIR, or build with `cargo build -p oj --release` in core/.');
        process.exit(1);
    }

    const workDir = mkdtempSync(join(tmpdir(), 'oj-headless-bench-'));
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        OJ_HOME: process.env.OJ_HOME ?? join(repoRoot, 'core'),
        OJ_TRUST: 'open',
    };

    const results: HeadlessVoiceTierResult[] = [];
    let warmupMs = 0;
    try {
        // Warm up kind WASM compilation once so tier measurements reflect steady-state authoring & render.
        const warmPatch = join(workDir, 'warmup.oj');
        const warmWav = join(workDir, 'warmup.wav');
        writeFileSync(warmPatch, buildHeadlessPatch(1).text);
        const twarm0 = performance.now();
        spawnSync(oj, ['render', warmPatch, '--seconds', '0.1', '--out', warmWav], {
            cwd: workDir,
            env,
            encoding: 'utf8',
        });
        warmupMs = round(performance.now() - twarm0);

        for (const voices of voiceTiers) {
            const patchPath = join(workDir, `song-${voices}.oj`);
            const wavPath = join(workDir, `song-${voices}.wav`);

            const tw0 = performance.now();
            const { text, nodes, wires } = buildHeadlessPatch(voices);
            writeFileSync(patchPath, text);
            const patchWriteMs = round(performance.now() - tw0);

            const tc0 = performance.now();
            const chk = spawnSync(oj, ['check', patchPath], { cwd: workDir, env, encoding: 'utf8' });
            const checkMs = round(performance.now() - tc0);
            const checkOk = chk.status === 0;

            const tr0 = performance.now();
            const rnd = spawnSync(oj, ['render', patchPath, '--seconds', String(audioSeconds), '--out', wavPath], {
                cwd: workDir,
                env,
                encoding: 'utf8',
            });
            const renderMs = round(performance.now() - tr0);
            const renderOk = rnd.status === 0 && existsSync(wavPath);

            const wavBytes = renderOk ? statSync(wavPath).size : 0;
            const analysis = renderOk ? analyzeWavBuffer(readFileSync(wavPath)) : { rmsDb: -120, peakDb: -120, nonSilent: false };
            const realtimeFactor = renderMs > 0 ? round((audioSeconds * 1_000) / renderMs, 2) : 0;
            const err = !checkOk ? chk.stderr.trim() : !renderOk ? rnd.stderr.trim() : undefined;

            const tierResult: HeadlessVoiceTierResult = {
                voices,
                nodes,
                wires,
                audioSeconds,
                patchWriteMs,
                checkMs,
                checkOk,
                renderMs,
                renderOk,
                realtimeFactor,
                wavBytes,
                rmsDb: analysis.rmsDb,
                peakDb: analysis.peakDb,
                nonSilent: analysis.nonSilent,
                ...(err ? { error: err } : {}),
            };
            results.push(tierResult);
            console.log(
                `  [headless] ${String(voices).padStart(4)} voices (${String(nodes).padStart(4)}n) | check=${checkMs.toFixed(1).padStart(7)}ms (${checkOk ? 'OK' : 'FAIL'}) | render ${audioSeconds}s=${renderMs.toFixed(1).padStart(8)}ms (${realtimeFactor.toFixed(2)}x RT) | rms=${analysis.rmsDb}dBFS peak=${analysis.peakDb}dBFS`,
            );
        }
    } finally {
        rmSync(workDir, { recursive: true, force: true });
    }

    const gitSha = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim() || 'unknown';
    const report: HeadlessSongReport = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        gitSha,
        ojBinary: oj,
        cpuCount: cpus().length,
        warmupMs,
        results,
    };

    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Saved headless workflow report to ${outPath}`);
}

if (import.meta.main) {
    await main();
}
