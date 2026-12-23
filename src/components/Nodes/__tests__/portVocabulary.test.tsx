/**
 * W6-SHIP item 4 — the registry calls the generic sound ports `In` and `Out`,
 * and an old song's wires, saved by port NAME, are read under those names: the
 * importer of old songs matches exactly (`core/importOldSong.ts`), so a port
 * renamed here loses a wire there. `engine/portVocabulary.ts` maps the retired
 * spellings. The cards of today are labelled by their kind's ports instead
 * (`core/projection.ts`).
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { currentPortName } from '../../../engine/portVocabulary';
import { nodeDefinitions } from '../../../engine/registry';

/** The words this vocabulary retired, as PORT LABELS. */
const RETIRED = ['Audio In', 'Audio Out', 'AUDIO IN', 'AUDIO OUT', 'AUDIO', 'INPUT', 'OUTPUT', 'Input', 'Output', 'Audio'];

describe('the registry, which old songs are matched against', () => {
    it.each(Object.values(nodeDefinitions).map((definition) => [definition.type, definition] as const))('%s calls its generic ports In and Out', (_type, definition) => {
        for (const port of definition.defaultPorts) {
            if (!['audio-in', 'audio-out', 'in', 'out'].includes(port.id)) continue;
            expect(['In', 'Out'], `${definition.type}.${port.id} = "${port.name}"`).toContain(port.name);
        }
    });
});

describe('a retired spelling', () => {
    it.each([
        ['audio-in', 'Audio In', 'input', 'In'],
        ['audio-in', 'Input', 'input', 'In'],
        ['audio-out', 'Audio Out', 'output', 'Out'],
        ['audio-out', 'Output', 'output', 'Out'],
        // `Audio` by DIRECTION: an output panel receives under the id `audio-out`.
        ['audio-out', 'Audio', 'output', 'Out'],
        ['audio-out', 'Audio', 'input', 'In'],
        // A port with a name of its own, or one the PLAYER named, is left alone.
        ['custom-port-1', 'Output', 'input', undefined],
        ['audio-in', 'Kick', 'input', undefined],
    ] as const)('%s "%s" as an %s', (id, name, direction, now) => {
        expect(currentPortName(id, name, direction)).toBe(now);
    });
});

describe('no source still authors a retired port name', () => {
    /** Every `.ts`/`.tsx` under the modules that MINT port names. */
    const SOURCES = [
        'src/engine/registry.ts',
    ];

    it.each(SOURCES)('%s', (path) => {
        const source = readFileSync(join(process.cwd(), path), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/[^\n]*/g, '');
        for (const word of ['Audio In', 'Audio Out']) {
            expect(source, `${path} still authors "${word}"`).not.toContain(`name: '${word}'`);
        }
        // The bare `'Audio'` and the `|| 'Input'` / `|| 'Output'` fallbacks are the
        // two shapes that fed the Sampler its old labels.
        expect(source).not.toContain("name: 'Audio'");
        expect(source).not.toMatch(/\|\|\s*'(Input|Output)'/);
    });

    it('every faceplate that hard-codes a socket label uses the pair', () => {
        // A label passed straight into a socket helper bypasses the registry.
        const root = join(process.cwd(), 'src/components/Nodes');
        const offenders: string[] = [];
        for (const name of readdirSync(root).filter((file) => file.endsWith('.tsx'))) {
            const source = readFileSync(join(root, name), 'utf8');
            for (const word of RETIRED) {
                const asLabel = new RegExp(`(?:label=|socket\\([^,]+,\\s*|portRow\\([^,]+,\\s*)['"\`]${word}['"\`]`);
                if (asLabel.test(source)) offenders.push(`${name}: "${word}"`);
            }
        }
        expect(offenders).toEqual([]);
    });
});
