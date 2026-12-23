/**
 * The breathing violet ring shows which cards an ask is at work on. A node
 * that renders its own `NodeShell` must pass `agentPending` itself, so every
 * one of them is mounted here through the real `NodeWrapper` with a real ask.
 */

import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closePatch, GROUP, shown, showPatch } from '../../../core/__tests__/corePatch';
import { useAskStore, _resetAsksForTests } from '../../../store/askStore';
import { NodeWrapper } from '../NodeWrapper';

/** Show one node, with an ask in this phase that has touched it, or another node. */
function renderNode(id: string, phase: 'working' | 'done', touched?: string) {
    showPatch(CARDS, [GROUP]);
    useAskStore.setState({ asks: [{ id: 1, words: 'louder', phase, text: '', touched: [touched ?? id], changed: true }] });
    return render(<NodeWrapper node={shown(id)} />);
}

beforeEach(_resetAsksForTests);
afterEach(() => {
    cleanup();
    closePatch();
});

/** A node of every card there is: a new card belongs here too. */
const CARDS = [
    'node add audio.mix', 'node subtract audio.subtract', 'node multiply audio.gain', 'node speaker audio.out',
    'node effect audio.filter', 'node pan audio.pan', 'node width audio.width',
    'node lfo ctl.lfo', 'node sampler audio.sampler', 'node looper audio.looper', 'node microphone audio.in', 'node recorder audio.recorder',
    'node group group.1',
];
const IDS = [...CARDS.map((line) => line.split(' ')[1]!), 'group/:inputs', 'group/:outputs'];

describe('the ring of an ask at work', () => {
    it.each(IDS)('is on %s while the ask that touched it runs', (id) => {
        const { container } = renderNode(id, 'working');
        expect(container.querySelector('.oj-node')!.className).toContain('is-agent-pending');
    });

    it.each(IDS)('leaves %s once the ask is done', (id) => {
        const { container } = renderNode(id, 'done');
        expect(container.querySelector('.oj-node')!.className).not.toContain('is-agent-pending');
    });

    it('is not on a node the ask did not touch', () => {
        const { container } = renderNode('add', 'working', 'another');
        expect(container.querySelector('.oj-node')!.className).not.toContain('is-agent-pending');
    });
});
