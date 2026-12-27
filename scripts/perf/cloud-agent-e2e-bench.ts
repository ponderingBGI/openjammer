#!/usr/bin/env bun
/**
 * End-to-End Headless Cloud Agent Song-Creation Latency & Reliability Benchmark.
 *
 * Drives a real headless `oj serve --ws 127.0.0.1:0 --device null --muted` engine
 * over WebSocket via `CoreSession` (no browser, no display, no sound card):
 *   1. Boot `oj serve --ws` + WebSocket snapshot handshake (`bootMs`, `connectMs`)
 *   2. Live multi-voice patch authoring via `session.edit(lines)` (`authorEditMs`)
 *   3. 20 live parameter round-trips (`set o0.freq`, `set f0.cutoff`: p50/p95/max)
 *   4. Atomic bad-edit refusal verification + `undo` round-trip (`refusalOk`, `undoMs`)
 *   5. Crash/disconnect recovery: kill `oj serve`, restart on the persisted `.oj`,
 *      reconnect `CoreSession`, verify all nodes survived (`recoveryMs`, `nodesPreserved`)
 *   6. Offline WAV export (`oj render --seconds N --out <wav>`) with PCM 16/24/32f
 *      non-silence, RMS/peak dBFS, zero NaN/Inf check, and realtime factor
 *
 * Usage:
 *   OJ_BIN=/path/to/oj bun scripts/perf/cloud-agent-e2e-bench.ts [--voices=4,16] [--seconds=2] [--out=perf-results/cloud-agent-e2e.json]
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { CoreSession } from '../../src/core/CoreSession';

export interface CloudAgentTierResult {
    voices: number;
    expectedNodes: number;
    bootMs: number;
    connectMs: number;
    authorOps: number;
    authorEditMs: number;
    paramSamples: number;
    paramP50Ms: number;
    paramP95Ms: number;
    paramMaxMs: number;
    refusalOk: boolean;
    undoMs: number;
    recoveryMs: number;
    nodesPreserved: boolean;
    renderSeconds: number;
    renderMs: number;
    renderOk: boolean;
    realtimeFactor: number;
    wavBytes: number;
    rmsDb: number;
    peakDb: number;
    nonSilent: boolean;
    nonFiniteSamples: number;
}

export interface CloudAgentReport {
    schemaVersion: 'openjammer.perf.cloud-agent.v1';
    generatedAt: string;
    gitSha: string;
    ojBinary: string;
    cpuCount: number;
    results: CloudAgentTierResult[];
}

export interface WavAnalysis {
    rmsDb: number;
    peakDb: number;
    nonSilent: boolean;
    nonFiniteSamples: number;
}

const round = (n: number, digits = 2): number => Number(n.toFixed(digits));

function percentile(sorted: readonly number[], fraction: number): number {
    if (!sorted.length) return 0;
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]!;
}

/** Deterministic edit lines to author a polyphonic multi-voice patch over `CoreSession.edit`. */
export function buildVoiceAuthorLines(voices: number): { lines: string[]; expectedNodes: number } {
    const lines: string[] = [];
    for (let v = 0; v < voices; v++) {
        const freq = 55 * 2 ** (((v * 7) % 36) / 12);
        const level = (0.35 / Math.max(1, Math.sqrt(voices))).toFixed(4);
        lines.push(`node o${v} audio.saw freq=${freq.toFixed(2)} level=${level}`);
        lines.push(`node f${v} audio.lowpass cutoff=${450 + (v % 10) * 260}`);
        lines.push(`node g${v} audio.gain gain=0.85`);
        lines.push(`node m${v} audio.mix`);
        lines.push(`wire o${v}.audio -> f${v}.audio`);
        lines.push(`wire f${v}.audio -> g${v}.audio`);
        lines.push(`wire g${v}.audio -> m${v}.a`);
        if (v > 0) lines.push(`wire m${v - 1}.audio -> m${v}.b`);
    }
    lines.push('node master audio.out');
    if (voices > 0) lines.push(`wire m${voices - 1}.audio -> master.audio`);
    return { lines, expectedNodes: voices * 4 + 1 };
}

/** Parse PCM 16/24-bit or IEEE float32 WAV and compute RMS/peak dBFS + non-finite sample count. */
export function analyzeCloudWav(buf: Buffer): WavAnalysis {
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
        return { rmsDb: -120, peakDb: -120, nonSilent: false, nonFiniteSamples: 0 };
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
    if (dataStart < 0 || dataSize <= 0) return { rmsDb: -120, peakDb: -120, nonSilent: false, nonFiniteSamples: 0 };

    let sumSq = 0;
    let peak = 0;
    let count = 0;
    let nonFiniteSamples = 0;

    if (audioFormat === 3 && bitsPerSample === 32) {
        for (let i = dataStart; i + 4 <= dataStart + dataSize; i += 4) {
            const s = buf.readFloatLE(i);
            if (!Number.isFinite(s)) {
                nonFiniteSamples++;
                continue;
            }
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
    return { rmsDb: toDb(rms), peakDb: toDb(peak), nonSilent: rms > 1e-4, nonFiniteSamples };
}

export function parsePositiveIntList(raw: string, flag: string): number[] {
    const values = raw.split(',').map((s) => Number(s.trim()));
    if (!values.length || values.some((n) => !Number.isInteger(n) || n <= 0)) {
        throw new Error(`Invalid ${flag}=${raw}: expected comma-separated positive integers`);
    }
    return values;
}

function findOjBinary(repoRoot: string): string | null {
    const candidates = [
        process.env.OJ_BIN ? resolve(process.env.OJ_BIN) : undefined,
        process.env.CARGO_TARGET_DIR ? join(resolve(repoRoot, 'core', process.env.CARGO_TARGET_DIR), 'release', 'oj') : undefined,
        process.env.CARGO_TARGET_DIR ? join(resolve(repoRoot, 'core', process.env.CARGO_TARGET_DIR), 'debug', 'oj') : undefined,
        join(repoRoot, 'core', 'target', 'release', 'oj'),
        join(repoRoot, 'core', 'target', 'debug', 'oj'),
    ].filter((p): p is string => typeof p === 'string');
    const found = candidates.find((p) => existsSync(p));
    return found ? resolve(found) : null;
}

async function waitForDoor(patchFile: string, timeoutMs = 45_000): Promise<{ url: string; word: string }> {
    const wsPath = `${patchFile}.ws`;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (existsSync(wsPath)) {
            const raw = readFileSync(wsPath, 'utf8').trim();
            if (raw.includes(' ')) {
                const [url, word] = raw.split(/\s+/) as [string, string];
                return { url, word };
            }
        }
        await Bun.sleep(25);
    }
    throw new Error(`Timed out waiting for ${wsPath}`);
}

async function connectSession(url: string, word: string, timeoutMs = 30_000): Promise<CoreSession> {
    const session = new CoreSession({ url, word, reconnect: false });
    const ready = new Promise<void>((resolveReady, rejectReady) => {
        const timer = setTimeout(() => rejectReady(new Error('Timed out waiting for CoreSession snapshot')), timeoutMs);
        session.on('loaded', () => {
            clearTimeout(timer);
            resolveReady();
        });
    });
    await session.connect();
    if (!session.hasSnapshot) await ready;
    return session;
}

async function stopChild(proc: ChildProcess | null): Promise<void> {
    if (!proc) return;
    if (proc.exitCode === null) {
        proc.kill('SIGTERM');
        await new Promise<void>((resolveDone) => {
            const timer = setTimeout(() => {
                proc.kill('SIGKILL');
                resolveDone();
            }, 3_000);
            proc.once('exit', () => {
                clearTimeout(timer);
                resolveDone();
            });
        });
    }
}

async function runTier(oj: string, env: NodeJS.ProcessEnv, voices: number, renderSeconds: number): Promise<CloudAgentTierResult> {
    const workDir = mkdtempSync(join(tmpdir(), `oj-cloud-agent-${voices}-`));
    const patchPath = join(workDir, 'song.oj');
    const wavPath = join(workDir, 'export.wav');
    writeFileSync(patchPath, '# empty starter patch\n');

    let proc: ChildProcess | null = null;
    let session: CoreSession | null = null;
    try {
        const tBoot0 = performance.now();
        proc = spawn(oj, ['serve', patchPath, '--ws', '127.0.0.1:0', '--device', 'null', '--muted'], {
            cwd: workDir,
            stdio: 'ignore',
            env,
        });
        const door = await waitForDoor(patchPath);
        const bootMs = round(performance.now() - tBoot0);

        const tConn0 = performance.now();
        session = await connectSession(door.url, door.word);
        const connectMs = round(performance.now() - tConn0);

        // 1. Author full polyphonic patch
        const { lines, expectedNodes } = buildVoiceAuthorLines(voices);
        const tAuthor0 = performance.now();
        const authored = await session.edit(lines);
        const authorEditMs = round(performance.now() - tAuthor0);
        if (!authored.ok) throw new Error(`Authoring edit failed: ${authored.reasons.join('; ')}`);

        // 2. 20 live parameter tweaks over WS
        const paramTimes: number[] = [];
        for (let i = 0; i < 20; i++) {
            const tp0 = performance.now();
            const res = await session.edit([`set o0.freq ${110 + i * 10}`, `set f0.cutoff ${600 + i * 50}`]);
            if (!res.ok) throw new Error(`Param edit failed: ${res.reasons.join('; ')}`);
            paramTimes.push(performance.now() - tp0);
        }
        const sortedParams = [...paramTimes].sort((a, b) => a - b);

        // 3. Atomic refusal check (invalid node kind) + genuine undo round-trip
        const badRes = await session.edit(['node bad_node nonexistent.kind']);
        const refusalOk = !badRes.ok && session.patch.nodes.size === expectedNodes;

        const extra = await session.edit(['set o0.freq 333']);
        if (!extra.ok) throw new Error('Setup edit before undo failed');
        const tUndo0 = performance.now();
        const undone = await session.edit(extra.undo);
        const undoMs = round(performance.now() - tUndo0);
        if (!undone.ok) throw new Error(`Undo failed: ${undone.reasons.join('; ')}`);

        // 4. Disconnect / crash recovery on persisted .oj file
        const tRec0 = performance.now();
        session.close();
        session = null;
        await stopChild(proc);
        proc = null;
        rmSync(`${patchPath}.ws`, { force: true });

        proc = spawn(oj, ['serve', patchPath, '--ws', '127.0.0.1:0', '--device', 'null', '--muted'], {
            cwd: workDir,
            stdio: 'ignore',
            env,
        });
        const door2 = await waitForDoor(patchPath);
        session = await connectSession(door2.url, door2.word);
        const recoveryMs = round(performance.now() - tRec0);
        const nodesPreserved = session.patch.nodes.size === expectedNodes;

        session.close();
        session = null;
        await stopChild(proc);
        proc = null;

        // 5. Offline cloud WAV render
        const tRender0 = performance.now();
        const rnd = spawnSync(oj, ['render', patchPath, '--seconds', String(renderSeconds), '--out', wavPath], {
            cwd: workDir,
            env,
            encoding: 'utf8',
        });
        const renderMs = round(performance.now() - tRender0);
        const renderOk = rnd.status === 0 && existsSync(wavPath);
        const wavBytes = renderOk ? statSync(wavPath).size : 0;
        const wav = renderOk ? analyzeCloudWav(readFileSync(wavPath)) : { rmsDb: -120, peakDb: -120, nonSilent: false, nonFiniteSamples: 0 };
        const realtimeFactor = renderMs > 0 ? round((renderSeconds * 1_000) / renderMs, 2) : 0;

        return {
            voices,
            expectedNodes,
            bootMs,
            connectMs,
            authorOps: lines.length,
            authorEditMs,
            paramSamples: paramTimes.length,
            paramP50Ms: round(percentile(sortedParams, 0.5)),
            paramP95Ms: round(percentile(sortedParams, 0.95)),
            paramMaxMs: round(sortedParams.at(-1) ?? 0),
            refusalOk,
            undoMs,
            recoveryMs,
            nodesPreserved,
            renderSeconds,
            renderMs,
            renderOk,
            realtimeFactor,
            wavBytes,
            rmsDb: wav.rmsDb,
            peakDb: wav.peakDb,
            nonSilent: wav.nonSilent,
            nonFiniteSamples: wav.nonFiniteSamples,
        };
    } finally {
        session?.close();
        await stopChild(proc);
        rmSync(workDir, { recursive: true, force: true });
    }
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const voicesRaw = args.find((a) => a.startsWith('--voices='))?.split('=')[1] ?? '4,16';
    const secondsRaw = args.find((a) => a.startsWith('--seconds='))?.split('=')[1] ?? '2';
    const outPath = args.find((a) => a.startsWith('--out='))?.split('=')[1] ?? 'perf-results/cloud-agent-e2e.json';

    const tiers = parsePositiveIntList(voicesRaw, '--voices');
    const renderSeconds = Number(secondsRaw);
    if (!Number.isFinite(renderSeconds) || renderSeconds <= 0) {
        throw new Error(`Invalid --seconds=${secondsRaw}: expected positive number`);
    }

    const repoRoot = resolve(import.meta.dir, '..', '..');
    const oj = findOjBinary(repoRoot);
    if (!oj) {
        console.error('No `oj` binary found. Set OJ_BIN or CARGO_TARGET_DIR, or build `oj` in core/.');
        process.exit(1);
    }

    const env: NodeJS.ProcessEnv = {
        ...process.env,
        OJ_HOME: process.env.OJ_HOME ?? join(repoRoot, 'core'),
        OJ_TRUST: 'open',
        OJ_FOREGROUND: '1',
    };

    const results: CloudAgentTierResult[] = [];
    for (const voices of tiers) {
        const res = await runTier(oj, env, voices, renderSeconds);
        results.push(res);
        console.log(
            `  [cloud-e2e] ${String(voices).padStart(3)} voices (${String(res.expectedNodes).padStart(3)}n) | boot=${res.bootMs}ms | author=${res.authorEditMs}ms | param p50=${res.paramP50Ms}ms p95=${res.paramP95Ms}ms | recovery=${res.recoveryMs}ms (ok=${res.nodesPreserved}) | render ${renderSeconds}s=${res.renderMs}ms (${res.realtimeFactor}x RT, rms=${res.rmsDb}dBFS, nan=${res.nonFiniteSamples})`,
        );
    }

    const gitSha = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim() || 'unknown';
    const report: CloudAgentReport = {
        schemaVersion: 'openjammer.perf.cloud-agent.v1',
        generatedAt: new Date().toISOString(),
        gitSha,
        ojBinary: oj,
        cpuCount: cpus().length,
        results,
    };

    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Saved cloud agent E2E report to ${outPath}`);
}

if (import.meta.main) {
    await main();
}
