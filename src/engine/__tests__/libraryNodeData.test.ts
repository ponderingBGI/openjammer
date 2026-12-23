/**
 * An old library node keeps no copy of which sounds are missing: that is
 * `LibraryItem.status`, a fact of this computer now, not of a saved project.
 * An old save that still carries the key imports like any other library node.
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OLD_NODE_TYPES } from '../oldNodeTypes';

/** Built, not written, so this file does not match its own grep. */
const FIELD = 'missing' + 'ItemIds';

function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
            sourceFiles(full, out);
        } else if (/\.tsx?$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry)) {
            out.push(full);
        }
    }
    return out;
}

describe('an old library node has no missing-items copy', () => {
    it('the library definition mints no such key in its default data', () => {
        const defaults = OLD_NODE_TYPES.library.data;
        expect(Object.keys(defaults)).not.toContain(FIELD);
        // The keys that DO carry the card's real state are untouched, so this is
        // a deletion and not a defaults rewrite.
        expect(defaults).toMatchObject({ itemRefs: [], playbackMode: 'oneshot', volume: 1 });
    });

    it('names the identifier in no source file', () => {
        const root = resolve(process.cwd(), 'src');
        const offenders = sourceFiles(root)
            .filter((file) => readFileSync(file, 'utf8').includes(FIELD))
            .map((file) => file.slice(resolve(process.cwd()).length + 1).replace(/\\/g, '/'));
        expect(offenders).toEqual([]);
    });
});
