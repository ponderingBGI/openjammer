import { describe, expect, test } from 'bun:test';
import {
    ALL_SUITES,
    buildRustEnv,
    formatManifestMarkdown,
    parseArgs,
    parseSuiteList,
    planSuites,
} from '../../perf/run-core-suite';

describe('run-core-suite', () => {
    test('parses valid suite lists and rejects invalid names', () => {
        expect(parseSuiteList('core, plugins, core')).toEqual(['core', 'plugins']);
        expect(() => parseSuiteList('')).toThrow();
        expect(() => parseSuiteList('bogus')).toThrow();
    });

    test('validates CLI arguments and plans commands cleanly', () => {
        const opts = parseArgs(['--quick', '--suites', 'core,library', '--jobs', '2', '--fail-regression-pct', '10'], '/repo');
        expect(opts.quick).toBe(true);
        expect(opts.suites).toEqual(['core', 'library']);
        expect(opts.jobs).toBe(2);
        expect(opts.failRegressionPct).toBe(10);

        const plans = planSuites(opts, '/repo', '/tmp/target');
        expect(plans).toHaveLength(2);
        expect(plans[0]!.suite).toBe('core');
        expect(plans[0]!.buildCmd).toContain('--release');
        expect(plans[0]!.runCmd[0]).toBe('/tmp/target/release/examples/bench_core');
        expect(plans[0]!.runCmd).toContain('--quick');
        expect(plans[1]!.suite).toBe('library');
        expect(plans[1]!.buildCmd).toBeUndefined();

        expect(() => parseArgs(['--jobs', '0'], '/repo')).toThrow();
        expect(() => parseArgs(['--fail-regression-pct', '-5'], '/repo')).toThrow();
        expect(() => parseArgs(['--nope'], '/repo')).toThrow();
    });

    test('configures fast local Rust release env unless --full-lto is requested', () => {
        const fast = buildRustEnv({}, false);
        expect(fast.OJ_FOREGROUND).toBe('1');
        expect(fast.CARGO_PROFILE_RELEASE_LTO).toBe('off');
        expect(fast.CARGO_PROFILE_RELEASE_CODEGEN_UNITS).toBe('16');

        const full = buildRustEnv({}, true);
        expect(full.CARGO_PROFILE_RELEASE_LTO).toBeUndefined();
    });

    test('renders combined Markdown manifest table for all suites', () => {
        expect(ALL_SUITES).toHaveLength(5);
        const md = formatManifestMarkdown({
            sha: 'abc1234',
            recordedAt: '2026-12-27T00:00:00Z',
            cpuCount: 4,
            memGib: 15,
            results: [{ suite: 'core', status: 'ok', durationMs: 12340, outputFile: '/tmp/core.json' }],
            sections: ['## Details'],
        });
        expect(md).toContain('OpenJammer Core Performance Suite (abc1234)');
        expect(md).toContain('| `core` | ok | 12.34 | /tmp/core.json |');
        expect(md).toContain('## Details');
    });
});
