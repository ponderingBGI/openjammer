/**
 * Unified OpenJammer Core/Engine/Plugins/Library/Agent benchmark orchestrator.
 *
 * Runs any subset of the core perf harnesses (`core`, `plugins`, `profile`,
 * `library`, `agent`), writes structured JSON scorecards + host metadata into
 * `--out-dir`, optionally compares every scorecard against `--baseline-dir`,
 * and produces a combined Markdown summary report.
 *
 * Usage:
 *   bun scripts/perf/run-core-suite.ts [--quick] [--suites core,plugins,profile,library,agent] \
 *     [--out-dir perf-results/latest] [--baseline-dir perf-results/baseline] \
 *     [--fail-regression-pct 15] [--full-lto]
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join, resolve } from 'node:path';

export type SuiteName = 'core' | 'plugins' | 'profile' | 'library' | 'agent';

export const ALL_SUITES: readonly SuiteName[] = ['core', 'plugins', 'profile', 'library', 'agent'];

export interface OrchestratorOptions {
    suites: SuiteName[];
    quick: boolean;
    outDir: string;
    baselineDir: string | null;
    failRegressionPct: number | null;
    fullLto: boolean;
    jobs: number;
}

export interface SuitePlan {
    suite: SuiteName;
    requiredFile: string;
    outputFile: string;
    buildCmd?: string[];
    runCmd: string[];
    cwd: string;
}

export interface SuiteRunResult {
    suite: SuiteName;
    status: 'ok' | 'skipped' | 'failed';
    durationMs: number;
    outputFile: string;
    detail?: string;
}

export function parseSuiteList(raw: string): SuiteName[] {
    const valid = new Set<string>(ALL_SUITES);
    const items = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    if (items.length === 0) throw new Error('--suites requires at least one suite name');
    const out: SuiteName[] = [];
    for (const item of items) {
        if (!valid.has(item)) {
            throw new Error(`unknown suite '${item}' (expected one of: ${ALL_SUITES.join(', ')})`);
        }
        if (!out.includes(item as SuiteName)) out.push(item as SuiteName);
    }
    return out;
}

export function parseArgs(argv: readonly string[], rootDir: string): OrchestratorOptions {
    const opts: OrchestratorOptions = {
        suites: [...ALL_SUITES],
        quick: false,
        outDir: join(rootDir, 'perf-results', 'core-suite'),
        baselineDir: null,
        failRegressionPct: null,
        fullLto: false,
        jobs: Math.max(1, Math.min(3, cpus().length)),
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '--quick') {
            opts.quick = true;
        } else if (arg === '--full-lto') {
            opts.fullLto = true;
        } else if (arg === '--suites') {
            opts.suites = parseSuiteList(argv[++i] ?? '');
        } else if (arg === '--out-dir') {
            const val = argv[++i];
            if (!val) throw new Error('--out-dir requires a path');
            opts.outDir = resolve(val);
        } else if (arg === '--baseline-dir') {
            const val = argv[++i];
            if (!val) throw new Error('--baseline-dir requires a path');
            opts.baselineDir = resolve(val);
        } else if (arg === '--fail-regression-pct') {
            const val = argv[++i];
            const n = Number(val);
            if (!val || !Number.isFinite(n) || n < 0) {
                throw new Error(`--fail-regression-pct expects a non-negative number, got '${val ?? ''}'`);
            }
            opts.failRegressionPct = n;
        } else if (arg === '--jobs') {
            const val = argv[++i];
            const n = Number(val);
            if (!val || !/^\d+$/.test(val) || !Number.isSafeInteger(n) || n <= 0) {
                throw new Error(`--jobs expects a positive integer, got '${val ?? ''}'`);
            }
            opts.jobs = n;
        } else if (arg === '--help' || arg === '-h') {
            console.log(
                'Usage: bun scripts/perf/run-core-suite.ts [--quick] [--suites core,plugins,profile,library,agent] [--out-dir dir] [--baseline-dir dir] [--fail-regression-pct 15] [--jobs 3] [--full-lto]',
            );
            process.exit(0);
        } else {
            throw new Error(`unknown argument: ${arg}`);
        }
    }
    return opts;
}

/** Build deterministic Rust release env avoiding 1-CGU LTO timeouts on 4-CPU VMs. */
export function buildRustEnv(base: NodeJS.ProcessEnv, fullLto: boolean): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(base)) {
        if (v !== undefined) env[k] = v;
    }
    env.OJ_FOREGROUND = env.OJ_FOREGROUND ?? '1';
    if (!fullLto) {
        env.CARGO_PROFILE_RELEASE_LTO = env.CARGO_PROFILE_RELEASE_LTO ?? 'off';
        env.CARGO_PROFILE_RELEASE_CODEGEN_UNITS = env.CARGO_PROFILE_RELEASE_CODEGEN_UNITS ?? '16';
        env.CARGO_PROFILE_RELEASE_OPT_LEVEL = env.CARGO_PROFILE_RELEASE_OPT_LEVEL ?? '2';
    }
    return env;
}

/** Resolve commands for each requested suite without executing them. */
export function planSuites(opts: OrchestratorOptions, rootDir: string, cargoTargetDir?: string): SuitePlan[] {
    const coreDir = join(rootDir, 'core');
    const targetDir = cargoTargetDir ?? join(coreDir, 'target');
    const releaseExamples = join(targetDir, 'release', 'examples');
    const quickFlag = opts.quick ? ['--quick'] : [];
    const jobsFlag = ['-j', String(opts.jobs)];

    return opts.suites.map((suite): SuitePlan => {
        const outputFile = join(opts.outDir, `${suite}.json`);
        switch (suite) {
            case 'core':
                return {
                    suite,
                    requiredFile: join(coreDir, 'oj', 'examples', 'bench_core.rs'),
                    outputFile,
                    buildCmd: ['cargo', 'build', '--release', '--locked', ...jobsFlag, '-p', 'oj', '--example', 'bench_core'],
                    runCmd: [join(releaseExamples, 'bench_core'), ...quickFlag, '--json', outputFile],
                    cwd: coreDir,
                };
            case 'plugins':
                return {
                    suite,
                    requiredFile: join(coreDir, 'oj', 'examples', 'bench_plugins.rs'),
                    outputFile,
                    buildCmd: [
                        'cargo',
                        'build',
                        '--release',
                        '--locked',
                        ...jobsFlag,
                        '-p',
                        'oj-plughost',
                        '-p',
                        'oj-plugtest',
                        '-p',
                        'oj',
                        '--example',
                        'bench_plugins',
                        '--bins',
                        '--lib',
                    ],
                    runCmd: [join(releaseExamples, 'bench_plugins'), ...quickFlag, '--json', outputFile],
                    cwd: coreDir,
                };
            case 'profile':
                return {
                    suite,
                    requiredFile: join(coreDir, 'oj', 'examples', 'profile_core.rs'),
                    outputFile,
                    buildCmd: ['cargo', 'build', '--release', '--locked', ...jobsFlag, '-p', 'oj', '--example', 'profile_core'],
                    runCmd: [join(releaseExamples, 'profile_core'), ...quickFlag, '--json', outputFile],
                    cwd: coreDir,
                };
            case 'library':
                return {
                    suite,
                    requiredFile: join(rootDir, 'scripts', 'perf', 'library-search-bench.ts'),
                    outputFile,
                    runCmd: ['bun', join(rootDir, 'scripts', 'perf', 'library-search-bench.ts'), ...quickFlag, '--json', outputFile],
                    cwd: rootDir,
                };
            case 'agent':
                return {
                    suite,
                    requiredFile: join(rootDir, 'scripts', 'perf', 'agent-song-bench.ts'),
                    outputFile,
                    runCmd: ['bun', join(rootDir, 'scripts', 'perf', 'agent-song-bench.ts'), ...quickFlag, '--json', outputFile],
                    cwd: rootDir,
                };
        }
    });
}

async function execStep(cmd: string[], cwd: string, env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
    const proc = Bun.spawn(cmd, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ]);
    return { code, stdout, stderr };
}

function gitShortSha(rootDir: string): string {
    const res = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD'], { cwd: rootDir });
    return res.exitCode === 0 ? res.stdout.toString().trim() : 'unknown';
}

export function formatManifestMarkdown(meta: {
    sha: string;
    recordedAt: string;
    cpuCount: number;
    memGib: number;
    results: SuiteRunResult[];
    sections: string[];
}): string {
    const lines = [
        `# OpenJammer Core Performance Suite (${meta.sha})`,
        '',
        `- Recorded: ${meta.recordedAt}`,
        `- Host: ${meta.cpuCount} CPUs, ${meta.memGib} GiB RAM`,
        '',
        '| Suite | Status | Duration (s) | Scorecard |',
        '|---|---|---:|---|',
    ];
    for (const r of meta.results) {
        lines.push(`| \`${r.suite}\` | ${r.status} | ${(r.durationMs / 1000).toFixed(2)} | ${r.outputFile} |`);
    }
    if (meta.sections.length > 0) {
        lines.push('', ...meta.sections);
    }
    return `${lines.join('\n')}\n`;
}

if (import.meta.main) {
    const rootDir = resolve(import.meta.dir, '..', '..');
    const opts = parseArgs(process.argv.slice(2), rootDir);
    mkdirSync(opts.outDir, { recursive: true });

    const env = buildRustEnv(process.env, opts.fullLto);
    const plans = planSuites(opts, rootDir, process.env.CARGO_TARGET_DIR);
    const results: SuiteRunResult[] = [];
    const sections: string[] = [];
    let hasFailure = false;

    for (const plan of plans) {
        const started = performance.now();
        if (!existsSync(plan.requiredFile)) {
            results.push({
                suite: plan.suite,
                status: 'skipped',
                durationMs: 0,
                outputFile: plan.outputFile,
                detail: `missing ${plan.requiredFile}`,
            });
            continue;
        }
        if (plan.buildCmd) {
            console.error(`[run-core-suite] building ${plan.suite} ...`);
            const built = await execStep(plan.buildCmd, plan.cwd, env);
            if (built.code !== 0) {
                hasFailure = true;
                results.push({
                    suite: plan.suite,
                    status: 'failed',
                    durationMs: Math.round(performance.now() - started),
                    outputFile: plan.outputFile,
                    detail: built.stderr.trim().slice(-400),
                });
                continue;
            }
        }
        console.error(`[run-core-suite] running ${plan.suite} ...`);
        const ran = await execStep(plan.runCmd, plan.cwd, env);
        const durationMs = Math.round(performance.now() - started);
        if (ran.code !== 0) {
            hasFailure = true;
            results.push({
                suite: plan.suite,
                status: 'failed',
                durationMs,
                outputFile: plan.outputFile,
                detail: ran.stderr.trim().slice(-400),
            });
            continue;
        }
        results.push({ suite: plan.suite, status: 'ok', durationMs, outputFile: plan.outputFile });
        if (ran.stdout.trim()) sections.push(ran.stdout.trim());

        const diffScript = join(rootDir, 'scripts', 'perf', 'core-diff.ts');
        if (opts.baselineDir && existsSync(diffScript)) {
            const baseFile = join(opts.baselineDir, `${plan.suite}.json`);
            if (existsSync(baseFile) && existsSync(plan.outputFile)) {
                const diffCmd = ['bun', diffScript, baseFile, plan.outputFile];
                if (opts.failRegressionPct !== null) {
                    diffCmd.push('--fail-regression-pct', String(opts.failRegressionPct));
                }
                const diffed = await execStep(diffCmd, rootDir, env);
                if (diffed.stdout.trim()) sections.push(diffed.stdout.trim());
                if (diffed.code !== 0) hasFailure = true;
            }
        }
    }

    const meta = {
        schema: 'openjammer.perf.manifest.v1',
        sha: gitShortSha(rootDir),
        recordedAt: new Date().toISOString(),
        cpuCount: cpus().length,
        memGib: Math.round((totalmem() / (1024 ** 3)) * 10) / 10,
        quick: opts.quick,
        results,
    };

    writeFileSync(join(opts.outDir, 'manifest.json'), `${JSON.stringify(meta, null, 2)}\n`);
    const md = formatManifestMarkdown({ ...meta, sections });
    writeFileSync(join(opts.outDir, 'summary.md'), md);
    process.stdout.write(md);

    if (hasFailure) process.exit(1);
}
