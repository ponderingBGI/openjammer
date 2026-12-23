/**
 * A write the player did not make is not theirs to undo.
 *
 * `updateNodeData` and `moveNodes` take `{ record: false }` for it (a device's
 * card finding its place, a value turned by the hardware): the write lands, the
 * card repaints, and `Ctrl+Z` still takes back the player's own last edit.
 * Recording stays the default.
 */

import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closePatch, openPatch, settled, shown } from '../../../core/__tests__/corePatch';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';

const store = () => useGraphStore.getState();
const steps = () => useHistoryStore.getState().cursor;
const volume = () => (shown('out').data as { volume?: number }).volume;

describe('the escape hatch is opt-in, not a blanket wrapper', () => {
    beforeEach(async () => void (await openPatch(['node out audio.out', 'layout node out place x=0 y=0'])));
    afterEach(closePatch);

    it('records a plain write: the player authoring is the default', async () => {
        store().updateNodeData('out', { volume: 0.4 });
        await settled();
        store().moveNodes(new Map([['out', { x: 50, y: 0 }]]));
        await settled();
        expect(steps()).toBe(2);
    });

    it('still lands a silent write, and undo passes over it to the player\'s own edit', async () => {
        store().updateNodeData('out', { isMuted: true });
        await settled();
        store().updateNodeData('out', { volume: 0.4 }, { record: false });
        store().moveNodes(new Map([['out', { x: 50, y: 0 }]]), { record: false });
        await settled();
        expect(volume()).toBe(0.4);
        expect(shown('out').position).toEqual({ x: 50, y: 0 });
        expect(steps()).toBe(1);

        act(() => useHistoryStore.getState().undo());
        await settled();
        expect(shown('out').data).toMatchObject({ isMuted: false, volume: 0.4 });
    });
});
