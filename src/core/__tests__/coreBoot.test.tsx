/**
 * Boot on the core: the old engine's crash recovery stays out of a patch the
 * engine serves. It restores nothing into it, leaves no session marker (a
 * crash on the core must not push the old engine's sessions towards Safe
 * Mode), and writes no emergency backup of the served patch for anything to
 * "recover". Since the interface always runs on the core, nothing outside the
 * old persistence even reaches it.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../..');
const OLD_RECOVERY = /\b(useCrashRecovery|registerEmergencyFlush|writeEmergencyBackup|clearEmergencyBackup)\b/;

async function* sources(dir: string): AsyncGenerator<string> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name !== '__tests__') yield* sources(path);
        } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
            yield path;
        }
    }
}

describe('crash recovery on the core', () => {
    it('is reached by nothing outside the old persistence', async () => {
        const reaching: string[] = [];
        for await (const file of sources(SRC)) {
            const name = relative(SRC, file);
            if (name.startsWith('persistence/')) continue;
            if (OLD_RECOVERY.test(await readFile(file, 'utf8'))) reaching.push(name);
        }
        expect(reaching).toEqual([]);
    });
});
