/**
 * The deploy of the page and its core (`.github/workflows/deploy-web.yml`):
 * a run of `main` by hand and one after CI wait in the same queue, and a
 * production run for a commit that is no longer main's head deploys nothing.
 * canari goes up at once, and after 50 times in a day at most every half hour
 * (`scripts/ci/web-due.sh`); a refusal at the day's limit is no failure. The steps are run as written, with
 * a `gh` and a Vercel CLI that answer what the test says.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const workflow = readFileSync(resolve(process.cwd(), '.github/workflows/deploy-web.yml'), 'utf8');

/** The `run: |` script of the step that starts with this line (`- name: …` or `- id: …`). */
function stepScript(start: string): string {
    const lines = workflow.split('\n');
    const at = lines.findIndex((line) => line.trim() === start);
    expect(at, `a step ${start}`).toBeGreaterThan(-1);
    const run = lines.findIndex((line, i) => i > at && line.trim() === 'run: |');
    const indent = lines[run]!.search(/\S/);
    const body: string[] = [];
    for (const line of lines.slice(run + 1)) {
        if (line.trim() && line.search(/\S/) <= indent) break;
        body.push(line.slice(indent + 2));
    }
    return body.join('\n');
}

let dir = '';
afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
});

/** Run the stale check for `sha` while main's head is `head`; what it outputs. */
function fresh(sha: string, head: string, production: boolean): string {
    dir = mkdtempSync(join(tmpdir(), 'deploy-web-'));
    const gh = join(dir, 'gh');
    writeFileSync(gh, `#!/bin/sh\necho ${head}\n`);
    chmodSync(gh, 0o755);
    const output = join(dir, 'output');
    writeFileSync(output, '');
    execFileSync('bash', ['-e', '-c', stepScript("- name: Still main's head?")], {
        env: {
            PATH: `${dir}:${process.env.PATH ?? ''}`,
            GITHUB_OUTPUT: output,
            GITHUB_STEP_SUMMARY: join(dir, 'summary'),
            REPO: 'owner/repo',
            SHA: sha,
            PRODUCTION: String(production),
        },
        stdio: 'pipe',
    });
    return readFileSync(output, 'utf8');
}

/** An executable of this name in `dir` that does what the script says. */
function standIn(name: string, script: string) {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/bash\n${script}\n`);
    chmodSync(file, 0o755);
}

/** What `web-due.sh` says when CI passed on `new` and this was deployed so many minutes ago, as the last of so many that day; `there` is where `new` stands to it. */
function due(deployed?: { minutesAgo: number; there: 'ahead' | 'identical' | 'behind'; today?: number }): string {
    dir = mkdtempSync(join(tmpdir(), 'deploy-web-'));
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
    const list = deployed
        ? Array.from({ length: 50 }, (_, i) => ({ sha: i ? `old${i}` : 'last', created_at: minutesAgo(i < (deployed.today ?? 50) ? deployed.minutesAgo + i : 1500 + i) }))
        : [];
    standIn('gh', `case "$2" in
*/runs*) said='{"workflow_runs":[{"head_sha":"new"}]}';;
*/deployments*) said='${JSON.stringify(list)}';;
*/compare/last...new) said='{"status":"${deployed?.there}"}';;
esac
jq -r "$4" <<< "$said"`);
    const said = execFileSync('bash', ['scripts/ci/web-due.sh'], { env: { PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'owner/repo' }, encoding: 'utf8' });
    rmSync(dir, { recursive: true, force: true });
    dir = '';
    return said.split(' ')[0]!.trim();
}

/** Run the deploy with a Vercel that says this; whether the step passed, and what it outputs. */
function deploy(vercel: string, canari: boolean): { passed: boolean; output: string } {
    dir = mkdtempSync(join(tmpdir(), 'deploy-web-'));
    standIn('bunx', vercel);
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const { status } = spawnSync('bash', ['-e', '-c', stepScript('- name: Deploy prebuilt')], {
        env: { PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(dir, 'summary'), RUNNER_TEMP: dir, VERCEL_CLI: 'vercel', PROD: '', CANARI: String(canari) },
    });
    const said = readFileSync(output, 'utf8');
    rmSync(dir, { recursive: true, force: true });
    dir = '';
    return { passed: status === 0, output: said };
}

describe('deploy-web', () => {
    it('puts canari up at once, after 50 times in a day at most every half hour, and never goes back', () => {
        expect(due()).toBe('due');
        expect(due({ minutesAgo: 31, there: 'ahead' })).toBe('due');
        expect(due({ minutesAgo: 12, there: 'ahead' })).toBe('wait');
        expect(due({ minutesAgo: 12, there: 'ahead', today: 49 })).toBe('due');
        expect(due({ minutesAgo: 90, there: 'identical' })).toBe('wait');
        expect(due({ minutesAgo: 90, there: 'behind' })).toBe('wait');
    });

    it('takes a refusal at the day\'s limit as no failure of canari, and any other as one', () => {
        const refusal = 'echo \'(code: "api-deployments-free-per-day")\' >&2; exit 1';
        expect(deploy('echo https://page.example', true)).toEqual({ passed: true, output: 'url=https://page.example\n' });
        expect(deploy(refusal, true)).toEqual({ passed: true, output: '' });
        expect(deploy(refusal, false).passed).toBe(false);
        expect(deploy('exit 1', true).passed).toBe(false);
    });

    it('queues a run of main by hand with the runs after CI on main', () => {
        const group = /^concurrency:\n {2}group: (.+)$/m.exec(workflow)?.[1];
        // `github.ref` is `refs/heads/main` by hand, where head_branch is `main`.
        expect(group).toBe('deploy-web-${{ github.event.workflow_run.head_branch || github.ref_name }}');
    });

    it('deploys production by hand only from the branch main, never a tag named main', () => {
        const ready = (ref: string) => {
            dir = mkdtempSync(join(tmpdir(), 'deploy-web-'));
            const output = join(dir, 'output');
            writeFileSync(output, '');
            const env = { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(dir, 'summary') };
            const inputs = { HAS_TOKEN: 'true', HAS_IDS: 'true', EVENT: 'workflow_dispatch', REF: ref, REF_NAME: 'main', SHA: 'a'.repeat(40), WANT_PRODUCTION: 'true' };
            execFileSync('bash', ['-e', '-c', stepScript('- id: check')], { env: { ...env, ...inputs }, stdio: 'pipe' });
            const said = readFileSync(output, 'utf8');
            rmSync(dir, { recursive: true, force: true });
            dir = '';
            return said;
        };
        expect(ready('refs/heads/main')).toContain('production=true');
        expect(ready('refs/tags/main')).toContain('production=false');
    });

    it('deploys production only while its commit is still main’s head', () => {
        expect(fresh('a'.repeat(40), 'a'.repeat(40), true)).toContain('current=true');
        expect(fresh('a'.repeat(40), 'b'.repeat(40), true)).toContain('current=false');
        // A preview never replaces production: it is not held back.
        expect(fresh('a'.repeat(40), 'b'.repeat(40), false)).toContain('current=true');
        expect(workflow).toMatch(/- name: Deploy prebuilt\n {8}if: steps\.fresh\.outputs\.current == 'true'\n/);
    });
});
