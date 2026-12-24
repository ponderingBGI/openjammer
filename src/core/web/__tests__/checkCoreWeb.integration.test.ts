/**
 * `bun run check:core-web` on a copy of the staged folder: it passes as
 * staged, and refuses a folder whose index lists a kind that runs a worker
 * program or reaches outside itself, even with every hash right. Skips (and
 * says so) when nothing is staged; `OJ_REQUIRED=1` makes that an error.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { skipWithoutOj } from '../../__tests__/ojBinary';

const ROOT = process.cwd();
const STAGED = join(ROOT, 'public', 'core-web');
const skip = skipWithoutOj(existsSync(join(STAGED, 'index.json')), 'the engine for a page: stage it with `bun run build:core-web`');
const made: string[] = [];

afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function copy(): string {
    const dir = mkdtempSync(join(tmpdir(), 'oj-check-core-web-'));
    made.push(dir);
    cpSync(STAGED, dir, { recursive: true });
    return dir;
}

function check(dir: string) {
    const ran = spawnSync(process.execPath.endsWith('bun') ? process.execPath : 'bun', [join(ROOT, 'scripts', 'check-core-web.ts'), dir], { cwd: ROOT, encoding: 'utf8' });
    return { status: ran.status, said: `${ran.stdout}${ran.stderr}` };
}

describe.skipIf(skip)('check:core-web', () => {
    it('passes the folder as it was staged', () => {
        const ran = check(copy());
        expect(ran.said).toContain('files match index.json');
        expect(ran.status).toBe(0);
    }, 60_000);

    it('refuses a kind that reaches the network, though its hash is the one listed', () => {
        const dir = copy();
        const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as { kinds: { file: string; sha256: string; parts: Array<{ id: string; manifest: number; inside?: number; module?: { bytes: number } }> } };
        const { kinds } = index;
        const saw = kinds.parts.findIndex((k) => k.id === 'audio.saw');
        const end = kinds.parts.slice(0, saw).reduce((sum, k) => sum + k.manifest + (k.inside ?? 0) + (k.module?.bytes ?? 0), 0) + kinds.parts[saw]!.manifest;
        const bytes = gunzipSync(readFileSync(join(dir, kinds.file)));
        const more = Buffer.from('\nneeds net\n');
        const pack = gzipSync(Buffer.concat([bytes.subarray(0, end), more, bytes.subarray(end)]));
        writeFileSync(join(dir, kinds.file), pack);
        kinds.parts[saw]!.manifest += more.length;
        kinds.sha256 = createHash('sha256').update(pack).digest('hex');
        writeFileSync(join(dir, 'index.json'), JSON.stringify(index));
        const ran = check(dir);
        expect(ran.status).toBe(1);
        expect(ran.said).toContain('audio.saw: it needs net');
    }, 60_000);
});
