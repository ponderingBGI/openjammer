/**
 * W5-P7 — the media faceplates. The Looper, Sampler and Library cards went
 * with the old engine in C2 (on the core they are a kind's face and the Library
 * panel); what is left here is the SamplerVisual card, the shared helpers and
 * the stylesheets, which the core's faces use too.
 *
 * What the redesign is only allowed to claim if it is pinned here:
 *
 *  1. The port DOM contract survives the rebuild on `NodeShell` — every port
 *     these four types advertise is still findable at
 *     `[data-node-id][data-port-id]` AND is (or wraps) the shared `.oj-port`
 *     carrying `data-port-type`. Their sockets moved from bespoke absolute
 *     positions into the body, so this is the assertion that says the cables
 *     still land.
 *  2. The Looper's transport states are visibly distinct and engine-driven —
 *     idle / recording / playing each render a different button and a different
 *     header read, and the recording state is carried by a CLASS plus a word,
 *     never by colour alone.
 *  3. The Looper's live trace and level meter never re-render the node: a frame
 *     writes SVG attributes and a custom property, and nothing else.
 *  4. A Sampler pad is a real, keyboard-operable patch point: Enter on a pad
 *     starts a connection (it is not a decorative tile).
 *  5. The Library never calls a native `confirm()` (UI-021) — it asks in the
 *     card, in an `alertdialog`, and only acts when the answer is yes. And the
 *     selection stays on the LAST GOOD sample when a delivery fails (UI-020).
 *  6. The duration and note-name helpers each live in exactly one place.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useCanvasStore } from '../../../store/canvasStore';

const { SamplerVisualNode } = await import('../SamplerVisualNode');
const { NodeWrapper } = await import('../NodeWrapper');
const { noteLabel } = await import('../../controls/noteNames');
const { formatSampleDuration } = await import('../../../utils/audioMetadata');

function resetGraph() {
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
    useCanvasStore.setState({
        isConnecting: false,
        connectingFrom: null,
        pendingDisconnect: null,
        hoverTarget: null,
    });
}

/** The shared props every schematic faceplate is handed by `NodeWrapper`. */
function faceProps(nodeId: string) {
    return {
        node: useGraphStore.getState().nodes.get(nodeId)!,
        hasConnection: () => false,
        handleHeaderMouseDown: () => {},
        handleNodeMouseEnter: () => {},
        handleNodeMouseLeave: () => {},
        isSelected: false,
        isDragging: false,
        isHoveredWithConnections: false,
        incomingConnectionCount: 0,
        style: {},
    };
}

beforeEach(() => {
    resetGraph();
});

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 1. The port DOM contract, restated for the four types this lane rebuilt
// ---------------------------------------------------------------------------

describe('P7 port contract', () => {
    it.each(['sampler-visual'] as const)(
        '%s: every advertised port is the shared socket, inside the body',
        (type) => {
            const id = useGraphStore.getState().addNode(type, { x: 0, y: 0 });
            const node = useGraphStore.getState().nodes.get(id)!;
            const { container } = render(<NodeWrapper node={node} />);

            expect(node.ports.length).toBeGreaterThan(0);
            for (const port of node.ports) {
                const marker = container.querySelector(
                    `[data-node-id="${CSS.escape(id)}"][data-port-id="${CSS.escape(port.id)}"]`,
                );
                expect(marker, `${type}: no marker for "${port.id}"`).not.toBeNull();
                const socket = marker!.classList.contains('oj-port')
                    ? marker
                    : marker!.querySelector('.oj-port');
                expect(socket, `${type}: "${port.id}" is not an .oj-port`).not.toBeNull();
                expect(marker!.getAttribute('data-port-type')).toBeTruthy();
            }
        },
    );

    it.each(['sampler-visual'] as const)(
        '%s: renders exactly one NodeShell header and no legacy .schematic-header',
        (type) => {
            const id = useGraphStore.getState().addNode(type, { x: 0, y: 0 });
            const { container } = render(
                <NodeWrapper node={useGraphStore.getState().nodes.get(id)!} />,
            );
            expect(container.querySelectorAll('.oj-node__header').length).toBe(1);
            expect(container.querySelectorAll('.schematic-header').length).toBe(0);
        },
    );
});

// ---------------------------------------------------------------------------
// 2 + 3. The Looper's transport, and the frame that never re-renders it
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 4. The Sampler and its pads
// ---------------------------------------------------------------------------

describe('SamplerVisual pads', () => {
    function withRow(nodeId: string, parentId: string) {
        useGraphStore.getState().updateNodeData(parentId, {
            rows: [{
                rowId: 'row-1',
                label: 'Keys',
                portCount: 4,
                gain: 1,
                spread: 1,
                sourceNodeId: 'kbd',
                sourcePortId: 'row-1',
                targetPortId: 'bundle-in',
            }],
        });
        return useGraphStore.getState().nodes.get(nodeId)!;
    }

    it('draws one KeyTile pad per key port, each carrying the shared socket', () => {
        const parentId = useGraphStore.getState().addNode('sampler', { x: 0, y: 0 });
        const visualId = useGraphStore.getState().addNode('sampler-visual', { x: 0, y: 0 });
        useGraphStore.setState((s) => {
            const nodes = new Map(s.nodes);
            nodes.set(visualId, { ...nodes.get(visualId)!, parentId });
            return { nodes };
        });
        withRow(visualId, parentId);

        const { container } = render(
            <SamplerVisualNode {...faceProps(visualId)} node={useGraphStore.getState().nodes.get(visualId)!} />,
        );
        const pads = container.querySelectorAll('.oj-key-tile--pad');
        expect(pads.length).toBe(4);
        for (const pad of pads) {
            expect(pad.querySelector('.oj-port[data-port-type="control"]')).not.toBeNull();
        }
    });

    it('a pad HIT starts a connection from that key — it is a real patch point', () => {
        const parentId = useGraphStore.getState().addNode('sampler', { x: 0, y: 0 });
        const visualId = useGraphStore.getState().addNode('sampler-visual', { x: 0, y: 0 });
        useGraphStore.setState((s) => {
            const nodes = new Map(s.nodes);
            nodes.set(visualId, { ...nodes.get(visualId)!, parentId });
            return { nodes };
        });
        withRow(visualId, parentId);

        const hits: string[] = [];
        const { container } = render(
            <SamplerVisualNode
                {...faceProps(visualId)}
                node={useGraphStore.getState().nodes.get(visualId)!}
                handlePortMouseDown={(portId) => hits.push(portId)}
            />,
        );

        const pads = container.querySelectorAll<HTMLButtonElement>('.oj-key-tile--pad');
        fireEvent.mouseDown(pads[2]);
        expect(hits).toEqual(['row-1-key-2']);

        // And from the keyboard, which is the half a mouse-only pad would lose.
        fireEvent.keyDown(pads[0], { key: 'Enter' });
        expect(hits).toEqual(['row-1-key-2', 'row-1-key-0']);
    });
});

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
        for (const rel of ['../SamplerVisualNode.tsx', '../CoreSamplerPanel.tsx']) {
            const src = await fs.readFile(path.resolve(__dirname, rel), 'utf8');
            expect(src).toContain("from '../controls/noteNames'");
            expect(src).not.toMatch(/const NOTE_NAMES/);
            expect(src).not.toMatch(/function midiToNoteName/);
        }
    });
});

// ---------------------------------------------------------------------------
// 7. The confirm actually TAKES the keyboard (the other half of UI-021)
//
// Refusing `confirm()` only helps if what replaces it behaves like a dialog.
// An `alertdialog` nobody is focused on announces into nothing and leaves Tab
// walking the card behind it — the native bug with better paint. The app has
// one rule and one place that keeps it (`Shell/confirmFocus`): the SAFE answer
// takes focus on open, Escape is an answer, and focus goes back to something
// real on close — never to the document body.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 8. The four stylesheets, held to the DESIGN.md floors a screenshot cannot
//    catch and a reviewer only notices by re-reading the whole file.
// ---------------------------------------------------------------------------

describe('P7 stylesheet floors', () => {
    // `_sockets.css` is edited by this lane too, so it is held to the same
    // floors — the P7 gate caught it sitting outside the list while carrying
    // four orphan blocks (W5-P7b deleted them; the gate keeps it honest).
    const SHEETS = [
        'LooperNode.css',
        'SamplerNode.css',
        'SamplerVisual.css',
        'LibraryNode.css',
        '_sockets.css',
    ];

    /** The 11px and 9.5px steps are the MONO voice (DESIGN.md §3, "The 13px
     *  Floor"). A sans run at either size is a bug. A block earns an exemption
     *  by declaring the mono face — or by being on this list, with a reason. */
    const MONO_BY_INHERITANCE = new Set([
        // `EditableLabel mono` puts `--font-mono` on this element itself.
        '.looper-layer__name .oj-editable-label__text',
    ]);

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
            const isMono =
                /font-family:\s*var\(--font-mono\)/.test(rule.body) ||
                rule.selector.split(',').every((s) => MONO_BY_INHERITANCE.has(s.trim()));
            expect(
                isMono,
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
// 9. W5-P7b — one gesture, one Ctrl+Z, and never the card.
//
// The P7 gate measured the worst outcome in the wave: no Looper action and no
// Library action reached the undo stack, so `Ctrl+Z` after one of them replayed
// the last GRAPH entry — which on a fresh canvas is still "add this node" — and
// the whole card left the screen with every take on it. These tests fail on the
// pre-P7b code for exactly that reason: the node count goes to zero.
// ---------------------------------------------------------------------------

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

    it('the playhead comment quotes the measurement that was actually taken', async () => {
        const sheet = await read('../LooperNode.css');
        expect(sheet).toContain('5.34 light / 5.96 dark');
        expect(sheet).not.toContain('5.03 light / 5.42 dark');
    });

    it('the key map prints notes, not indices', () => {
        const parentId = useGraphStore.getState().addNode('sampler', { x: 0, y: 0 });
        const visualId = useGraphStore.getState().addNode('sampler-visual', { x: 0, y: 0 });
        useGraphStore.setState((s) => {
            const nodes = new Map(s.nodes);
            nodes.set(visualId, { ...nodes.get(visualId)!, parentId });
            return { nodes };
        });
        useGraphStore.getState().updateNodeData(parentId, {
            rootNote: 60,
            rows: [{
                rowId: 'row-1',
                label: 'Keys',
                portCount: 3,
                gain: 1,
                spread: 2,
                sourceNodeId: 'kbd',
                sourcePortId: 'row-1',
                targetPortId: 'bundle-in',
            }],
        });

        const { container } = render(
            <SamplerVisualNode {...faceProps(visualId)} node={useGraphStore.getState().nodes.get(visualId)!} />,
        );

        // ROOT C4, SPREAD 2 semitones -> C4, D4, E4. The pad PRINTS the note and
        // keeps the exact offset in its accessible name.
        expect([...container.querySelectorAll('.oj-key-tile--pad')].map((p) => p.textContent))
            .toEqual(['C4', 'D4', 'E4']);
        expect(screen.getByRole('button', { name: 'Key 2, D4, +2.0 semitones from root' })).toBeTruthy();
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
