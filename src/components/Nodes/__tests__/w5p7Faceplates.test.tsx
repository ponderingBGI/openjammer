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
                '../../Clips/AudioClipVisual.tsx',
                '../../Library/CoreLibraryPanel.tsx',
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
// 8. The four stylesheets, held to the DESIGN.md floors a screenshot cannot
//    catch and a reviewer only notices by re-reading the whole file.
// ---------------------------------------------------------------------------

describe('P7 stylesheet floors', () => {
    // `_sockets.css` is edited by this lane too, so it is held to the same
    // floors — the P7 gate caught it sitting outside the list while carrying
    // four orphan blocks (W5-P7b deleted them; the gate keeps it honest).
    const SHEETS = [
        'SamplerNode.css',
        'LibraryNode.css',
        '_sockets.css',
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

// ---------------------------------------------------------------------------
// 10. W5-P7b — the gate's three blocking findings and the lane follow-ups.
// ---------------------------------------------------------------------------

describe('P7b — M1: a tag hue is identity, never a contrast ground', () => {
    async function css() {
        const fs = await import('node:fs/promises');
        const path = await import('node:path');
        return fs.readFile(path.resolve(__dirname, '..', 'LibraryNode.css'), 'utf8');
    }

    /** Rule blocks as `{ selector, body }`, comments stripped. */
    function blocks(text: string) {
        const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
        return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
            selector: m[1]!.trim().replace(/\s+/g, ' '),
            body: m[2]!,
        }));
    }

    it('no chip anywhere sits on a --tag-color ground', async () => {
        for (const rule of blocks(await css())) {
            if (!/chip|__tag\b/.test(rule.selector)) continue;
            expect(
                /background[^;]*--tag-color/.test(rule.body),
                `"${rule.selector}" grounds text on an hsl(hash(user text)) wash, `
                    + 'which cannot be proven AA for an arbitrary tag name',
            ).toBe(false);
        }
    });

    it('the hue is still spent where it costs nothing: the hairline round the left-panel name', async () => {
        const name = blocks(await css()).find((rule) => rule.selector === '.library-tag__name');
        expect(name, 'the tag name rule is missing').toBeTruthy();
        expect(name!.body).toMatch(/border:[^;]*var\(--tag-color\)/);
        expect(name!.body).not.toMatch(/background[^;]*--tag-color/);
        expect(await css()).not.toContain('.library-tag__dot');
    });
});

describe('P7b — lane follow-ups', () => {
    async function read(rel: string) {
        const fs = await import('node:fs/promises');
        const path = await import('node:path');
        return fs.readFile(path.resolve(__dirname, rel), 'utf8');
    }

    it('_sockets.css keeps only the block that still has an emitter', async () => {
        const sheet = await read('../_sockets.css');
        for (const orphan of ['.port-row', '.port-label', '.keyboard-schematic-body', '.instrument-output-port']) {
            expect(sheet.split('*/').join('')).not.toContain(`${orphan} {`);
        }
        // The `!important` port-size rule out-ranked inline sizes that no longer
        // exist, and restated what `Port.css` already declares.
        expect(sheet).not.toContain('!important');
        expect(sheet).toContain('.bundle-port-row');
    });

});

// ---------------------------------------------------------------------------
// 12. W5-P7c — the three fixes the P7b gate blocked on, each pinned by the
//     property it broke rather than by the text of the rule that fixes it.
// ---------------------------------------------------------------------------

describe('P7c — F2: the tag identity hairline actually renders', () => {
    it('keeps no private restatement of ListRow\'s body layout', async () => {
        const fs = await import('node:fs/promises');
        const path = await import('node:path');
        // Comments stripped: the file explains the deletion by NAMING the rule
        // it deleted, which is the point of the comment and would otherwise
        // fail its own assertion.
        const css = (await fs.readFile(path.resolve(__dirname, '../LibraryNode.css'), 'utf8'))
            .replace(/\/\*[\s\S]*?\*\//g, '');
        expect(css).not.toContain('.library-tag .oj-list-row__body');
        // The file-row rule survives, but ONLY for the two declarations that
        // really override the component (the filename's 120px floor and the
        // flex that lets the trailing cluster be the side that gives).
        const fileRow = css.match(/\.library-file-row \.oj-list-row__body\s*\{([^}]*)\}/)?.[1] ?? '';
        expect(fileRow).toContain('min-width: 120px');
        expect(fileRow).not.toContain('display: flex');
        expect(fileRow).not.toContain('align-items');
    });
});
