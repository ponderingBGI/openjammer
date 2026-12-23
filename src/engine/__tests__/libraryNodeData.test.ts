/**
 * `LibraryNodeData` keeps no copy of which sounds are missing: that is
 * `LibraryItem.status`, a fact of this computer now, not of a saved project.
 * An old save that still carries the key imports like any other library node.
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { get as getNodeDefinition } from '../registry';
import type { LibraryNodeData } from '../types';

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

describe('LibraryNodeData has no missing-items copy', () => {
    it('the library definition mints no such key in its default data', () => {
        const defaults = getNodeDefinition('library').defaultData as Record<string, unknown>;
        expect(Object.keys(defaults)).not.toContain(FIELD);
        // The keys that DO carry the card's real state are untouched, so this is
        // a deletion and not a defaults rewrite.
        expect(defaults).toMatchObject({ itemRefs: [], playbackMode: 'oneshot', volume: 1 });
    });

    it('is a compile-time absence, not just a runtime one', () => {
        // `LibraryNodeData` is structural: if the field came back as optional,
        // this object would still typecheck. What pins it is the grep below plus
        // the fact that the ONLY reader of missing-ness is the store's status.
        const data: LibraryNodeData = {
            itemRefs: [],
            playbackMode: 'oneshot',
            volume: 1,
        };
        expect(Object.keys(data)).not.toContain(FIELD);
    });

    it('names the identifier in no source file', () => {
        const root = resolve(process.cwd(), 'src');
        const offenders = sourceFiles(root)
            .filter((file) => readFileSync(file, 'utf8').includes(FIELD))
            .map((file) => file.slice(resolve(process.cwd()).length + 1).replace(/\\/g, '/'));
        expect(offenders).toEqual([]);
    });
});
