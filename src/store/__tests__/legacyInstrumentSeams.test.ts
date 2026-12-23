/**
 * W6-P11b — the seam table.
 *
 * One legacy node, every public door into a live document. `migrateLegacyInstrumentNode`
 * (`engine/nodeTypeMigrations`) is the single map that keeps a saved session from going
 * silent when the five fixed-voice types were deleted; this test asserts each WIRED door
 * actually calls it, so unwiring one fails loudly here rather than on a player's canvas.
 *
 * Honest limit — read before trusting it: this catches a REGRESSION at a known seam. It
 * cannot detect a NEW seam somebody adds tomorrow. The durable fix is architectural
 * (make `loadGraph` the single door every document walks through); it is a follow-up.
 *
 * The consequence-level pins live elsewhere and are NOT subsumed by this table:
 * `graphStore.test.ts` (every voice through `loadGraph`) and `serialization.test.ts` (the imported node
 * resolves to a real `Instrument` faceplate, not `MISSING_DEFINITION`).
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { useGraphStore } from '../graphStore';
import { useHistoryStore } from '../historyStore';
import { importWorkflow } from '../../engine/serialization';
import type { GraphNode } from '../../engine/types';

/** The one legacy node every seam is fed, in its on-disk shape. */
const LEGACY_TYPE = 'cello';
const EXPECTED_ID = 'gm-cello';

function legacyNode() {
    return {
        id: 'legacy-1',
        type: LEGACY_TYPE,
        category: 'instruments',
        position: { x: 0, y: 0 },
        data: { offsets: { 'input-1': -12 }, activeInputs: ['input-1'] },
        ports: [{ id: 'audio-out', name: 'Output', type: 'audio', direction: 'output' }],
        parentId: null,
        childIds: [],
        specialNodes: [],
    };
}

/** What every seam has to hand back. */
interface MigratedShape {
    type: string;
    data: Record<string, unknown>;
}


/** Every public door a legacy node can walk through, and how to walk it. */
const SEAMS: { seam: string; load: () => MigratedShape }[] = [
    {
        seam: 'graphStore.loadGraph — project folder + crash recovery',
        load: () => {
            useGraphStore.getState().loadGraph([legacyNode() as unknown as GraphNode], []);
            return useGraphStore.getState().nodes.get('legacy-1')! as unknown as MigratedShape;
        },
    },
    {
        seam: 'serialization.importWorkflow — the headless, store-free import contract',
        load: () => {
            const imported = importWorkflow({
                version: '1.1.0',
                name: 'legacy',
                createdAt: new Date().toISOString(),
                nodes: [legacyNode()],
                connections: [],
            } as unknown as Parameters<typeof importWorkflow>[0]);
            return imported.nodes.find(n => n.id === 'legacy-1')! as unknown as MigratedShape;
        },
    },
];

describe('legacy instrument types: every document seam migrates', () => {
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

    it.each(SEAMS)('$seam', ({ load }) => {
        const migrated = load();
        expect(migrated.type).toBe('instrument');
        expect(migrated.data.instrumentId).toBe(EXPECTED_ID);
    });

    it('covers every caller of migrateLegacyInstrumentNode that exists today', () => {
        // The docblock's rule is "every caller IS the seam list". Two callers
        // since the old collaboration bridge went, two rows — if someone wires
        // a third, this count is the nudge to add it (it cannot detect an
        // UNWIRED third seam; nothing cheap can).
        expect(SEAMS).toHaveLength(2);
    });
});
