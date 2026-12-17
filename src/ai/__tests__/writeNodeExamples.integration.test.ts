/**
 * The examples `write_node`'s description teaches the model with
 * (`pi-openjammer-graph/index.ts`, `WRITE_NODE_EXAMPLES`) compile and play
 * with the real `oj`: each is written as `kinds/made.<name>/` beside a patch
 * of its own, allowed in a grants file of the test's own, and rendered.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it
 * (fails under `OJ_REQUIRED=1`).
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { engineEnv, OJ, skipWithoutOj } from '../../core/__tests__/ojBinary';

const EXTENSION = readFileSync(resolve(process.cwd(), 'pi-openjammer-graph/index.ts'), 'utf8');

/** The examples, as the extension writes them: one a line, `{ what, name, ports, source }` in single quotes. */
const EXAMPLES = [...EXTENSION.matchAll(/\{ what: '([^']+)', name: '([^']+)', ports: '([^']*)', source: '([^']*)' \}/g)].map((m) => ({
    what: m[1]!,
    name: m[2]!,
    ports: m[3]!.replace(/\\n/g, '\n'),
    source: m[4]!.replace(/\\n/g, '\n'),
}));

describe('write_node\'s examples', () => {
    it('are there, and the description gives every one', () => {
        expect(EXAMPLES.map((e) => e.what)).toEqual(['an effect', 'an instrument', 'a loop']);
        expect(EXTENSION).toContain('...WRITE_NODE_EXAMPLES.map(');
        expect(EXTENSION).toContain('description: WRITE_NODE_DESCRIPTION,');
    });
});

describe.skipIf(skipWithoutOj())('write_node\'s examples on the real oj', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oj-write-node-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    const oj = (args: string[]) => {
        const run = spawnSync(OJ!, args, {
            cwd: dir,
            encoding: 'utf8',
            env: engineEnv({ OJ_GRANTS: join(dir, 'grants'), OJ_BUILT: join(dir, 'built'), OJ_STORE: '', OJ_TRUST: 'open' }),
        });
        return { ok: run.status === 0, said: `${run.stdout}${run.stderr}` };
    };

    for (const example of EXAMPLES) {
        it(`${example.what} (made.${example.name}) compiles and plays once allowed`, () => {
            const id = `made.${example.name}`;
            const folder = join(dir, example.name);
            mkdirSync(join(folder, 'kinds', id), { recursive: true });
            writeFileSync(join(folder, 'kinds', id, 'kind.oj'), `kind ${id}\n${example.ports}\n`);
            writeFileSync(join(folder, 'kinds', id, 'kind.sig'), `${example.source}\n`);
            const effect = /^in audio stream$/m.test(example.ports);
            // An instrument is played a note: key 60, again every 50 ms.
            const notes = /^in (\w+) event note$/m.exec(example.ports)?.[1];
            const patch = join(folder, 'patch.oj');
            writeFileSync(patch, [
                ...(effect ? ['node s audio.sine freq=220 level=0.5'] : []),
                ...(notes ? ['node beat ctl.pulse rate=20', 'node keys note.steps s1=60 length=1'] : []),
                `node x ${id}`,
                'node out audio.out',
                ...(effect ? ['wire s.audio -> x.audio'] : []),
                ...(notes ? ['wire beat.tick -> keys.step', `wire keys.notes -> x.${notes}`] : []),
                'wire x.audio -> out.audio',
                '',
            ].join('\n'));
            const built = oj(['build', patch]);
            expect(built.ok, built.said).toBe(true);
            const granted = oj(['grant', id, patch]);
            expect(granted.ok, granted.said).toBe(true);
            const rendered = oj(['render', patch, '--seconds', '0.2', '--out', join(folder, 'out.wav')]);
            expect(rendered.ok, rendered.said).toBe(true);
            // An effect lets the sine through, changed, and an instrument plays its note: no render is silent (`peak 0.000`).
            expect(effect || notes).toBeTruthy();
            expect(rendered.said).toMatch(/peak \d\.\d{3}/);
            expect(rendered.said).not.toMatch(/peak 0\.000\b/);
        }, 120_000);
    }
});
