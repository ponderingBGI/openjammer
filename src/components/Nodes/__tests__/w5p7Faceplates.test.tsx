/**
 * W5-P7 — the media stylesheets and helpers. The Looper, Sampler and Library
 * cards went with the old engine; what is held here is what the core's faces
 * and the Library panel still use: one duration helper, one note-name helper,
 * and the floors of the stylesheets a screenshot cannot catch.
 */

import { describe, expect, it } from 'vitest';
import { noteLabel } from '../../controls/noteNames';
import { formatSampleDuration } from '../../../utils/audioMetadata';

// ---------------------------------------------------------------------------
// 6. One helper each
// ---------------------------------------------------------------------------

describe('shared helpers', () => {
    it('the sample-length voice is one function, imported by everyone who speaks it', async () => {
        expect(formatSampleDuration(0.42)).toBe('0.4s');
        expect(formatSampleDuration(3.2)).toBe('3s');
        expect(formatSampleDuration(0)).toBe('0s');

        const sources = await Promise.all(
            [
                '../../Library/SoundRow.tsx',
            ].map(async (rel) => {
                const fs = await import('node:fs/promises');
                const path = await import('node:path');
                return fs.readFile(path.resolve(__dirname, rel), 'utf8');
            }),
        );
        for (const src of sources) {
            expect(src).toContain('formatSampleDuration');
            // Nobody keeps a private copy any more.
            expect(src).not.toMatch(/function formatDuration/);
        }
    });

    it('the note-name voice is one function too', async () => {
        expect(noteLabel(60)).toBe('C4');
        const fs = await import('node:fs/promises');
        const path = await import('node:path');
        const src = await fs.readFile(path.resolve(__dirname, '../CoreSamplerPanel.tsx'), 'utf8');
        expect(src).toContain("from '../controls/noteNames'");
        expect(src).not.toMatch(/const NOTE_NAMES/);
        expect(src).not.toMatch(/function midiToNoteName/);
    });
});

// ---------------------------------------------------------------------------
// 8. The stylesheets, held to the DESIGN.md floors a screenshot cannot
//    catch and a reviewer only notices by re-reading the whole file.
// ---------------------------------------------------------------------------

describe('P7 stylesheet floors', () => {
    const SHEETS = [
        'SamplerNode.css',
        '../Library/CoreLibraryPanel.css',
    ];

    /** The 11px and 9.5px steps are the MONO voice (DESIGN.md §3, "The 13px
     *  Floor"). A sans run at either size is a bug. A block earns an exemption
     *  by declaring the mono face. */

    async function read(name: string) {
        const fs = await import('node:fs/promises');
        const path = await import('node:path');
        return fs.readFile(path.resolve(__dirname, '..', name), 'utf8');
    }

    /** Rule blocks as `{ selector, body }`, comments stripped. */
    function blocks(css: string) {
        const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
        return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
            selector: m[1].trim().replace(/\s+/g, ' '),
            body: m[2],
        }));
    }

    it.each(SHEETS)('%s: no sans run below the 13px floor', async (name) => {
        for (const rule of blocks(await read(name))) {
            if (!/font-size:\s*var\(--text-(xs|micro)\)/.test(rule.body)) continue;
            expect(
                /font-family:\s*var\(--font-mono\)/.test(rule.body),
                `${name}: "${rule.selector}" sets 11px/9.5px without the mono face`,
            ).toBe(true);
        }
    });

    it.each(SHEETS)('%s: no literal colour, no glow, no bespoke reduced-motion block', async (name) => {
        const css = await read(name);
        expect(css, 'a literal colour is a bug — every value is a token').not.toMatch(
            /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/,
        );
        expect(css, 'only a live cable or meter may glow').not.toMatch(/drop-shadow|filter\s*:/);
        expect(css, 'global.css owns the blanket reduced-motion rule').not.toContain(
            'prefers-reduced-motion',
        );
    });

    it.each(SHEETS)('%s: mixes in oklab, like the other 80 rules in the app', async (name) => {
        expect(await read(name)).not.toContain('color-mix(in srgb');
    });
});
