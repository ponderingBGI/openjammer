/**
 * What the store's actions do on the core, against the fake engine: each is
 * asked of the engine, comes back as a projection, and is one step of undo.
 * `coreGraph.integration.test.ts` does the same on a real engine; this runs
 * where there is none.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { oneSound, tag, tags } from '../../test/librarySound';
import { closePatch, openPatch, settled, shown, type OpenPatch } from './corePatch';

const store = () => useGraphStore.getState();
const steps = () => useHistoryStore.getState().cursor;
const ids = () => [...store().nodes.keys()].sort();
const cables = () => [...store().connections.values()].map((c) => `${c.sourceNodeId} > ${c.targetNodeId}`).sort();
const volume = () => (shown('out').data as { volume: number }).volume;
const undo = async () => {
    store().undo();
    await settled();
};
const redo = async () => {
    store().redo();
    await settled();
};

let open: OpenPatch;
beforeEach(async () => {
    open = await openPatch([
        'node fx audio.filter', 'node out audio.out volume=0.8', 'wire fx.audio -> out.audio',
        'layout node fx place x=0 y=0', 'layout node out place x=300 y=0',
    ]);
});
afterEach(closePatch);

describe('a gesture', () => {
    it('makes one step of all that is turned in it, nested or not, and none of nothing', async () => {
        store().beginGesture();
        store().endGesture();
        await settled();
        expect(steps()).toBe(0);

        store().beginGesture();
        store().updateNodeData('out', { volume: 0.3 });
        store().beginGesture();
        store().updateNodeData('out', { volume: 0.5 });
        store().endGesture();
        await settled();
        expect(steps()).toBe(0);
        store().updateNodeData('out', { volume: 0.7 });
        store().endGesture();
        await settled();
        expect([steps(), volume()]).toEqual([1, 0.7]);
        await undo();
        expect(volume()).toBe(0.8);
        await redo();
        expect(volume()).toBe(0.7);
    });

    it('an edit outside one is a step of its own', async () => {
        store().updateNodeData('out', { volume: 0.5 });
        await settled();
        expect([steps(), volume()]).toEqual([1, 0.5]);
    });
});

describe('cards', () => {
    it('that are moved together land together, as one step', async () => {
        store().moveNodes(new Map([['fx', { x: 20, y: 30 }], ['out', { x: 320, y: 30 }]]));
        await settled();
        expect([shown('fx').position, shown('out').position]).toEqual([{ x: 20, y: 30 }, { x: 320, y: 30 }]);
        expect(steps()).toBe(1);
        await undo();
        expect([shown('fx').position, shown('out').position]).toEqual([{ x: 0, y: 0 }, { x: 300, y: 0 }]);
    });

    it('are drawn where another page puts one, and what else is said in the same breath is drawn too', async () => {
        store().moveNodes(new Map([['fx', { x: 20, y: 30 }]]));
        // A move draws only the card that moved; this must not be lost with it.
        store().updateNodeData('out', { volume: 0.25 });
        await settled();
        expect([shown('fx').position, volume()]).toEqual([{ x: 20, y: 30 }, 0.25]);
        const fx = shown('fx');
        open.engine.tellAll('layout set out.x 640');
        await settled();
        expect(shown('out').position).toEqual({ x: 640, y: 0 });
        expect(shown('fx')).toBe(fx);
        open.engine.tellAll('layout set out.y 80');
        open.engine.tellAll('op set out.volume 0.5');
        await settled();
        expect([shown('out').position, volume()]).toEqual([{ x: 640, y: 80 }, 0.5]);
    });

    it('that are deleted take their cables, and one undo brings all back', async () => {
        store().selectNodes(['fx', 'out']);
        store().deleteSelected();
        await settled();
        expect([ids(), cables(), steps(), store().selectedNodeIds.size]).toEqual([[], [], 1, 0]);
        await undo();
        expect([ids(), cables()]).toEqual([['fx', 'out'], ['fx > out']]);
        await redo();
        expect(ids()).toEqual([]);
    });

    it('are pasted as often as asked from one copy, and chosen', async () => {
        store().selectNodes(['fx', 'out']);
        store().copySelected();
        store().pasteClipboard();
        await settled();
        expect(ids()).toHaveLength(4);
        expect(cables()).toHaveLength(2);
        const first = [...store().selectedNodeIds].sort();
        expect(first).toHaveLength(2);
        expect(first).not.toEqual(['fx', 'out']);
        expect(steps()).toBe(1);
        // Duplicating another card leaves what was copied alone.
        store().selectNode('fx');
        store().duplicateSelected();
        await settled();
        expect(ids()).toHaveLength(5);
        store().pasteClipboard({ x: 900, y: 900 });
        await settled();
        expect(ids()).toHaveLength(7);
        await undo();
        await undo();
        await undo();
        expect(ids()).toEqual(['fx', 'out']);
    });

    it('that are keyboards keep their number, and a copy takes the next free one', async () => {
        open = await openPatch(['node keys keys.in', 'layout node keys place x=0 y=0 key=2']);
        const key = (id: string) => open.engine.layout.nodes.get(id)?.sets.get('key');
        store().selectNode('keys');
        store().duplicateSelected();
        await settled();
        const copy = ids().find((id) => id !== 'keys')!;
        expect([key('keys'), key(copy)]).toEqual(['2', '3']);
        store().selectNode('keys');
        store().deleteSelected();
        await settled();
        expect(key(copy)).toBe('3');
        await undo();
        expect([key('keys'), key(copy)]).toEqual(['2', '3']);
    });
});

describe('a cable', () => {
    it('moved to another output changes its source as one step', async () => {
        open = await openPatch(['node a audio.filter', 'node b audio.filter', 'node out audio.out', 'wire a.audio -> out.audio']);
        store().reconnectConnection('out.audio', 'b', 'audio:out', 'out', 'audio');
        await settled();
        expect([cables(), steps()]).toEqual([['b > out'], 1]);
        await undo();
        expect(cables()).toEqual(['a > out']);
    });

    it('taken out is one step', async () => {
        store().removeConnection('out.audio');
        await settled();
        expect([cables(), steps()]).toEqual([[], 1]);
        await undo();
        expect(cables()).toEqual(['fx > out']);
    });
});

describe('the library, which shares the history', () => {
    beforeEach(oneSound);

    it('is undone in its turn between two edits of the patch', async () => {
        store().updateNodeData('out', { volume: 0.5 });
        await settled();
        tag('drums');
        store().updateNodeData('out', { volume: 0.2 });
        await settled();
        await undo();
        expect([volume(), tags()]).toEqual([0.5, ['drums']]);
        await undo();
        expect([volume(), tags()]).toEqual([0.5, []]);
        await undo();
        expect(volume()).toBe(0.8);
        await redo();
        await redo();
        expect([volume(), tags()]).toEqual([0.5, ['drums']]);
    });
});
