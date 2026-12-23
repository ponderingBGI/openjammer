/**
 * The menus and the topbar never raise a native dialog: it blocks the main
 * thread, cannot be styled or Escaped like the rest of the app, and takes the
 * keyboard away from an instrument that may be sounding.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Every `.ts`/`.tsx` file under a directory, recursively. */
function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
        else if (/\.tsx?$/.test(entry)) out.push(full);
    }
    return out;
}

describe('W6-CLEAN — UI-021 is closed for the topbar', () => {
    // `AppMenuBar` lives beside the Topbar it renders into; `Toolbar/` holds the
    // menu primitives it is built from. Neither may reach for a native dialog.
    const roots = ['src/components/Toolbar', 'src/components/Shell'];

    it.each(roots)('has no native confirm()/alert()/prompt() in %s', (root) => {
        const offenders: string[] = [];
        for (const file of sourceFiles(resolve(process.cwd(), root))) {
            if (file.includes('__tests__')) continue;
            const source = readFileSync(file, 'utf8')
                // Prose about the ban is not the ban being broken.
                .replace(/\/\*[\s\S]*?\*\//g, '')
                .replace(/\/\/.*$/gm, '');
            if (/(?<![.\w])(confirm|alert|prompt)\s*\(/.test(source)) offenders.push(file);
        }
        expect(offenders).toEqual([]);
    });
});
