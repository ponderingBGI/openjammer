/**
 * The examples `write_node`'s description teaches a model with compile and
 * play with the real `oj`: each is written as `kinds/made.<name>/` beside a
 * patch of its own, allowed in a grants file of the test's own, and rendered.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it
 * (fails under `OJ_REQUIRED=1`).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { engineEnv, OJ, skipWithoutOj } from '../../../core/__tests__/ojBinary';
import { WRITE_NODE_EXAMPLES, WRITE_NODE_RUST_EXAMPLE as RUST } from '../writeNodeHelp';

/** Whether `rustc` here builds for wasm32, as `oj` needs for a `kind.rs`. */
const WASM32 = (() => {
    const run = spawnSync('rustc', ['--print', 'target-libdir', '--target', 'wasm32-unknown-unknown'], { encoding: 'utf8' });
    return run.status === 0 && run.stdout.trim() !== '' && existsSync(run.stdout.trim());
})();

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

    for (const example of WRITE_NODE_EXAMPLES) {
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

    // Needs a Rust compiler for wasm32 too, as the app installs one.
    it.skipIf(!WASM32)('the Rust lowpass (made.lp) builds and plays once allowed, lower than what it is given', () => {
        const id = `made.${RUST.name}`;
        const folder = join(dir, 'rust');
        mkdirSync(join(folder, 'kinds', id), { recursive: true });
        writeFileSync(join(folder, 'kinds', id, 'kind.oj'), `kind ${id}\n${RUST.ports}\n`);
        writeFileSync(join(folder, 'kinds', id, 'kind.rs'), `${RUST.source}\n`);
        const patch = join(folder, 'patch.oj');
        const play = (cutoff: number) => {
            writeFileSync(patch, ['node s audio.sine freq=4000 level=0.5', `node x ${id} cutoff=${cutoff}`, 'node out audio.out', 'wire s.audio -> x.audio', 'wire x.audio -> out.audio', ''].join('\n'));
            const rendered = oj(['render', patch, '--seconds', '0.2', '--out', join(folder, 'out.wav')]);
            expect(rendered.ok, rendered.said).toBe(true);
            return Number(/peak (\d\.\d{3})/.exec(rendered.said)?.[1]);
        };
        // A written kind.rs waits for its grant too.
        writeFileSync(patch, `node x ${id}\nnode out audio.out\nwire x.audio -> out.audio\n`);
        const refused = oj(['render', patch, '--seconds', '0.1', '--out', join(folder, 'out.wav')]);
        expect(refused.ok, refused.said).toBe(false);
        expect(refused.said).toContain(`oj grant ${id}`);
        const granted = oj(['grant', id, patch]);
        expect(granted.ok, granted.said).toBe(true);
        // The grant is for the kind's version: the patch around it may change.
        const open = play(20000);
        const low = play(100);
        expect(open).toBeGreaterThan(0.3);
        expect(low).toBeGreaterThan(0);
        expect(low).toBeLessThan(open / 4);
    }, 120_000);
});
