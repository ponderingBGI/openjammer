/**
 * The deploy of the page and its core (`.github/workflows/deploy-web.yml`):
 * a run of `main` by hand and one after CI wait in the same queue, and a
 * production run for a commit that is no longer main's head deploys nothing.
 * The step is run as written, with a `gh` that answers main's head.
 */

import { execFileSync } from 'node:child_process';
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

describe('deploy-web', () => {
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
