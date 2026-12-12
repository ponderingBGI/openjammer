import { fireEvent } from '@testing-library/react';
import { getHintState } from '@openjammer/oj-ui';
/**
 * W6-Z T2 — the degraded-plugin badge: right voice, right sheet.
 *
 * The badge is now a word in a tinted pill (`StatusPill`, `.node-plugin-error-pill`)
 * instead of the round amber "!" mark it was: the owner's rule is no status
 * dots, a state is its label in a tinted pill. The conditions below are the
 * same ones the round mark was held to.
 *
 * `.node-plugin-error-pill` is the ONE thing that changes on a node when a
 * hosted plugin goes missing or crashes and the engine degrades it to a labeled
 * passthrough (invariant #4a — a held note beats a glitch). It was `10px
 * var(--font-sans)`: a sans run under the app's 13px functional floor AND a size
 * that is not on the type scale at all. And it was declared in
 * `SamplerNode.css` — a faceplate sheet that does not emit it — while
 * `NodeWrapper.tsx`, which does, owns `SchematicBase.css` next door.
 *
 * Both halves are pinned here, because both are how it went wrong: a run drifts
 * off the scale most easily when it is filed under a component that never looks
 * at it.
 *
 * The badge is reachable in a test without a real crash: `pluginDegraded` reads
 * `node.data.pluginLoadError`, the same boolean the executors write through
 * `setNodePluginLoadError`. So the first test renders the REAL element from the
 * REAL flag — no stub, no fault injection — and the sheet tests hold the run.
 */

import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NodeWrapper } from '../NodeWrapper';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import type { NodeData } from '../../../engine/types';

/** What a control says on hover, through the one hint system: its hint, then its explain words. */
function hoverHint(element: Element): string {
    fireEvent.pointerEnter(element, { pointerType: 'mouse' });
    const target = getHintState().target;
    return [target?.hint, target?.explain].filter(Boolean).join(' ');
}

const SHARED_SHEET = 'src/components/Nodes/SchematicBase.css';
const FACEPLATE_SHEET = 'src/components/Nodes/SamplerNode.css';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

/** `selector { … }` pairs, comments stripped so a comment can quote a token. */
function rules(css: string): { selector: string; body: string }[] {
    const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
    return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
        selector: m[1]!.trim().replace(/\s+/g, ' '),
        body: m[2]!,
    }));
}

const badgeRule = (css: string) =>
    rules(css).find((rule) => rule.selector === '.node-plugin-error-pill');

describe('the degraded-plugin badge renders from the engine flag', () => {
    beforeEach(() => {
        useGraphStore.setState({
            nodes: new Map(),
            connections: new Map(),
            connectionsByNode: new Map(),
            rootNodeIds: [],
            selectedNodeIds: new Set(),
            selectedConnectionIds: new Set(),
            clipboard: null,
            version: 0,
        });
        useHistoryStore.getState().clear();
    });

    it('marks a node whose plugin is missing or crashed, and only that node', () => {
        const graph = useGraphStore.getState();
        const degradedId = graph.addNode('effect', { x: 0, y: 0 });
        const healthyId = graph.addNode('effect', { x: 300, y: 0 });
        // The real flag the executors set — `pluginLoadError`, off the undo history.
        graph.updateNodeData<NodeData>(degradedId, { pluginLoadError: true }, { record: false });

        const { container } = render(<>
            <NodeWrapper node={useGraphStore.getState().nodes.get(degradedId)!} />
            <NodeWrapper node={useGraphStore.getState().nodes.get(healthyId)!} />
        </>);

        const badges = container.querySelectorAll('.node-plugin-error-pill');
        expect(badges).toHaveLength(1);
        // It says what it is to a screen reader, and it does not steal focus.
        expect(badges[0]!.getAttribute('aria-label')).toBe('Plugin missing or crashed');
        expect(badges[0]!.hasAttribute('tabindex')).toBe(false);
        // The hover explanation stays.
        expect(hoverHint(badges[0]!)).toMatch(/missing or crashed/);
        // A word in a warning-tinted pill, not a glyph in a round mark.
        expect(badges[0]!.textContent!.trim()).toBe('Error');
        expect(badges[0]!.classList.contains('oj-status-pill')).toBe(true);
        expect(badges[0]!.getAttribute('data-status')).toBe('warn');
        // The title sits in its own run, so it can truncate before the pill does.
        expect(badges[0]!.parentElement!.querySelector('.node-plugin-degraded-title__text')).not.toBeNull();
        expect(container.querySelectorAll('.node-plugin-error-badge')).toHaveLength(0);
    });
});

describe('the badge is styled by the sheet its emitter owns', () => {
    it('lives in SchematicBase.css, the shared node chrome NodeWrapper imports', () => {
        expect(read('src/components/Nodes/NodeWrapper.tsx')).toContain("import './SchematicBase.css'");
        expect(badgeRule(read(SHARED_SHEET))).toBeDefined();
    });

    it('no longer squats in the Sampler faceplate sheet', () => {
        expect(badgeRule(read(FACEPLATE_SHEET))).toBeUndefined();
    });

    it('speaks the micro MONO voice, not a 10px sans off the scale', () => {
        const body = badgeRule(read(SHARED_SHEET))!.body;
        expect(body).toMatch(/font-family:\s*var\(--font-mono\)/);
        expect(body).toMatch(/font-size:\s*var\(--text-micro\)/);
        expect(body).toMatch(/letter-spacing:\s*var\(--tracking-micro\)/);
        expect(body).toMatch(/text-transform:\s*uppercase/);
        expect(body).not.toMatch(/var\(--font-sans\)/);
        expect(body).not.toMatch(/font-size:\s*10px/);
        // It never shrinks: the title gives way first.
        expect(body).toMatch(/flex:\s*0 0 auto/);
    });

    it('is a tinted pill, not a round mark with its own fill and ink', () => {
        // The round mark was a 14px amber disc inked with `--text-on-accent`
        // (it was `--bg-primary` once: 2.27:1 in the light theme). The pill
        // takes its wash and its contrast-safe ink from StatusPill's `warn`
        // state, so this rule sets neither, and no fixed round well.
        const body = badgeRule(read(SHARED_SHEET))!.body;
        expect(body).not.toMatch(/width:\s*14px/);
        expect(body).not.toMatch(/background:/);
        expect(body).not.toMatch(/color:\s*var\(--bg-primary\)/);    });

    it('lets the title truncate before the pill', () => {
        const text = rules(read(SHARED_SHEET)).find((rule) => rule.selector === '.node-plugin-degraded-title__text')!.body;
        expect(text).toMatch(/min-width:\s*2em/);
        expect(text).toMatch(/text-overflow:\s*ellipsis/);
        expect(text).toMatch(/overflow:\s*hidden/);
    });
});

/**
 * The same strict rule `src/components/__tests__/typeFloor.test.ts` holds the
 * panel sheets to, applied to the two node sheets this lane touched: a block
 * that sets a sub-13px size must SAY it is mono, in that block. Inheritance is
 * invisible to a reader, and "it happens to inherit mono from an ancestor" is
 * exactly how a 10px sans badge ships and survives two audits.
 */
describe.each([SHARED_SHEET, FACEPLATE_SHEET])('%s type floor', (path) => {
    const css = read(path);
    const MICRO = /font-size:\s*var\(--text-(xs|micro)\)|font-size:\s*(9\.5|1[012])px/;

    it('sets no sub-13px size without declaring the mono face beside it', () => {
        const offenders = rules(css)
            .filter((rule) => MICRO.test(rule.body))
            .filter((rule) => !/font-family:\s*var\(--font-mono\)/.test(rule.body))
            .map((rule) => rule.selector);
        expect(offenders).toEqual([]);
    });

    it('names only sizes that are on the scale', () => {
        for (const [, value] of css.matchAll(/font-size:\s*([^;]+);/g)) {
            expect(value.trim()).toMatch(
                /^var\(--text-(2xl|xl|lg|md|sm|xs|micro)\)$|^(30|22|15|14|13|11|9\.5)px$|^inherit$|^1em$/,
            );
        }
    });
});
