/**
 * A closed dock never holds the tab order. Its rooms stay mounted, so opening
 * is instant and no scroll position is lost; while a room is not the one in
 * use it is `inert` and `aria-hidden`, also while it is still on its way out,
 * and `hidden` once it is gone. The canvas is always live, except under Studio.
 */

import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ArrangementSurface } from '../../Arrangement/ArrangementSurface';
import { useArrangementStore } from '../../../store/arrangementStore';

beforeAll(() => {
    class TestResizeObserver {
        observe() {}
        disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(cleanup);

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('a closed dock is out of the tab order', () => {
    it('is inert and aria-hidden even while it is still PAINTED (mid-transition)', () => {
        useArrangementStore.getState().setArrangement(null);
        // `visible` without `active` is the transition-out window: on screen,
        // animating, and no longer the surface the player is driving.
        const { container } = render(<ArrangementSurface active={false} visible songNodeId="song-1" />);
        const surface = container.querySelector('.arrangement-surface')!;
        expect(surface.hasAttribute('inert'), 'a painted peer is the case `hidden` cannot cover').toBe(true);
        expect(surface.getAttribute('aria-hidden')).toBe('true');
        expect(surface.hasAttribute('hidden'), 'it is still on screen').toBe(false);
    });

    it('adds display:none once the transition has finished', () => {
        useArrangementStore.getState().setArrangement(null);
        const { container } = render(<ArrangementSurface active={false} songNodeId="song-1" />);
        const surface = container.querySelector('.arrangement-surface')!;
        expect(surface.hasAttribute('hidden')).toBe(true);
        expect(surface.hasAttribute('inert')).toBe(true);
        const css = source('src/components/Arrangement/ArrangementSurface.css');
        expect(css, 'the surface sets display:flex, so [hidden] has to be re-asserted').toContain('.arrangement-surface[hidden] { display: none; }');
    });

    /* Asserted against the source: the two rooms carry the same pair. */
    it.each([
        ['src/components/PianoRoll/PianoRollSurfaceHost.tsx', 'data-surface-root="pianoroll"'],
        ['src/components/Arrangement/ArrangementSurface.tsx', 'data-surface-root="arrangement"'],
    ])('%s declares inert + aria-hidden on its surface root', (path, marker) => {
        const text = source(path);
        expect(text).toContain(marker);
        // Same JSX tag: `[^>]` cannot leave the element it started in.
        const inTag = (attribute: string) =>
            new RegExp(`${marker.replace(/[[\]]/g, '\\$&')}[^>]*${attribute}=\\{`);
        expect(text, `${marker} must be inert when it is not active`).toMatch(inTag('inert'));
        expect(text, `${marker} must be aria-hidden when it is not active`).toMatch(inTag('aria-hidden'));
    });

    /*
     * And the doc that teaches the law says the law. `docs/shell.md` is where a
     * contributor looks before touching `Tab`, and it was describing the old,
     * descendant-wide rule.
     */
    it('is what docs/shell.md teaches', () => {
        const doc = source('docs/shell.md');
        expect(doc).toContain('inert');
        expect(doc, 'the old rule was "inside a [data-surface-root]"').not.toMatch(/`Tab` only reaches\n`view\.toggleArrangement` when the target is `document\.body` or inside a\n`\[data-surface-root\]`/);
    });
});
