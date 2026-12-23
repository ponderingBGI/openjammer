/**
 * W5-P6b — the two must-fixes from the P6 review.
 *
 *  (M1, the old Microphone's and Recorder's meters on the shared `meterScale`,
 *  went with those faces in C2.)
 *  M2 — the shared refusal pulse starts immediately. `--motion-fast` is
 *     `<duration> <easing>`, so an explicit duration in front of it would slide
 *     the token's own 120ms into `animation-delay`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('M2 — the refusal pulse starts the moment the refusal does', () => {
    // The stylesheet as it ships, read off disk — the assertion is about the
    // declaration a browser will parse, not about a mocked value.
    const css = readFileSync(
        resolve(process.cwd(), 'src/components/Nodes/SchematicBase.css'),
        'utf8',
    );

    /** The one shared refusal rule, as it ships. */
    const rule = css.slice(
        css.indexOf('.schematic-node.flashing'),
        css.indexOf('@keyframes oj-node-refuse'),
    );

    it('passes --motion-fast as the whole timing, with no duration in front of it', () => {
        expect(rule).toContain('oj-node-refuse');
        const animation = /animation:\s*([^;]+);/.exec(rule)?.[1].trim();
        expect(animation).toBe('oj-node-refuse var(--motion-fast) 2 alternate');
        // A second time value before/after the token would land in the delay slot.
        expect(/\d+m?s/.test(animation!.replace('var(--motion-fast)', ''))).toBe(false);
    });

    it('declares no animation-delay (or an explicit 0s)', () => {
        const delay = /animation-delay:\s*([^;]+);/.exec(rule)?.[1].trim();
        expect(delay === undefined || delay === '0s' || delay === '0ms').toBe(true);
    });

    it('takes its duration and easing from the motion token, not a literal', () => {
        expect(rule).toContain('var(--motion-fast)');
        expect(rule).not.toMatch(/animation-duration:\s*\d/);
        expect(rule).not.toMatch(/cubic-bezier/);
    });
});
