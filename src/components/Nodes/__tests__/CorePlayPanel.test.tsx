import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { GraphNode } from '../../../engine/types';
import { PlayPanel } from '../CoreLiveFaces';
import type { CoreSession } from '../../../core/CoreSession';
import { installCoreKeys, pressPedal, releasePedal, setKeysMode, setKeysModes, useCoreKeys } from '../../../core/coreKeys';
import { CORE_KIND_KEY } from '../../../core/nodeKeys';
import { useAudioStore } from '../../../store/audioStore';
import { useGraphStore } from '../../../store/graphStore';

const node = (id: string, kind: string) => ({ id, type: 'core', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: kind } }) as unknown as GraphNode;

describe('the Play panel', () => {
    afterEach(() => {
        cleanup();
        useCoreKeys.setState({ playing: null, modes: new Map() });
        useAudioStore.getState().setCurrentMode(1);
    });

    it('says the keys play the node Play was pressed on, not the one of the mode', () => {
        const a = node('a', 'midi.in');
        const b = node('b', 'keys.in');
        useGraphStore.setState({ nodes: new Map([['a', a], ['b', b]]) });
        setKeysModes(new Map([['b', 2]]));
        setKeysMode(2);
        const state = (n: GraphNode, kind: string) => {
            const { container, unmount } = render(<PlayPanel node={n} kind={kind} />);
            const text = container.querySelector('.core-play__state')!.textContent;
            unmount();
            return text;
        };
        expect(state(b, 'keys.in')).toMatch(/^Keys play/);
        useCoreKeys.setState({ playing: 'a' });
        expect(state(b, 'keys.in')).not.toMatch(/^Keys play/);
        expect(state(a, 'midi.in')).toMatch(/^Keys play/);
        // Play on a node that is gone takes nothing: the mode's plays again.
        useCoreKeys.setState({ playing: 'gone' });
        expect(state(b, 'keys.in')).toMatch(/^Keys play/);
    });

    it('lets the pedal its pointer holds go when the rows give way to the piano, and not the one the keys hold', () => {
        const sent: string[] = [];
        const session = { note: async (line: string) => (sent.push(line), { ok: true, lines: [], reasons: [] }) } as unknown as CoreSession;
        const off = installCoreKeys(session, () => null, () => () => {});
        try {
            const split = node('split', 'keys.in');
            const wired = new Map([['w', { id: 'w', sourceNodeId: 'split', sourcePortId: 'row1', targetNodeId: 'lead', targetPortId: 'notes' }]]);
            useGraphStore.setState({ nodes: new Map([['split', split]]), connections: wired } as never);
            const { container } = render(<PlayPanel node={split} kind="keys.in" />);
            fireEvent.pointerDown(container.querySelector('[data-core-pedal]')!);
            expect(useCoreKeys.getState().pedal).toBe('split');
            // The last row wire goes while the pointer holds Space: the piano
            // takes the rows' place, and no pointer-up will reach the pedal.
            act(() => useGraphStore.setState({ connections: new Map() } as never));
            expect(container.querySelector('[data-core-pedal]')).toBeNull();
            expect(useCoreKeys.getState().pedal).toBeNull();
            expect(sent.at(-1)).toBe('note split cc 64 0');
            // Space on the computer holds a pedal the face never took: it stays.
            act(() => useGraphStore.setState({ connections: wired } as never));
            pressPedal('split');
            act(() => useGraphStore.setState({ connections: new Map() } as never));
            expect(useCoreKeys.getState().pedal).toBe('split');
        } finally {
            off();
            useCoreKeys.setState({ pedal: null });
            useGraphStore.setState({ connections: new Map() } as never);
        }
    });

    it('keeps the pedal down while Space or the pointer still holds it, and lifts it with the last', () => {
        const sent: string[] = [];
        const session = { note: async (line: string) => (sent.push(line), { ok: true, lines: [], reasons: [] }) } as unknown as CoreSession;
        const off = installCoreKeys(session, () => null, () => () => {});
        try {
            const split = node('split', 'keys.in');
            const wired = new Map([['w', { id: 'w', sourceNodeId: 'split', sourcePortId: 'row1', targetNodeId: 'lead', targetPortId: 'notes' }]]);
            useGraphStore.setState({ nodes: new Map([['split', split]]), connections: wired } as never);
            const { container } = render(<PlayPanel node={split} kind="keys.in" />);
            const space = container.querySelector('[data-core-pedal]')!;
            // Space holds it; the pointer presses and lets go of the key on the card: Space holds it still.
            pressPedal('split');
            fireEvent.pointerDown(space);
            fireEvent.pointerUp(space);
            expect(useCoreKeys.getState().pedal).toBe('split');
            expect(sent.filter((line) => line === 'note split cc 64 0')).toEqual([]);
            releasePedal('keys');
            expect(useCoreKeys.getState().pedal).toBeNull();
            expect(sent.at(-1)).toBe('note split cc 64 0');
            // The other way round: Space let go while the pointer holds it.
            fireEvent.pointerDown(space);
            pressPedal('split');
            releasePedal('keys');
            expect(useCoreKeys.getState().pedal).toBe('split');
            fireEvent.pointerUp(space);
            expect(useCoreKeys.getState().pedal).toBeNull();
            expect(sent.filter((line) => line.startsWith('note split cc 64'))).toEqual(['note split cc 64 1', 'note split cc 64 0', 'note split cc 64 1', 'note split cc 64 0']);
        } finally {
            off();
            useCoreKeys.setState({ pedal: null });
            useGraphStore.setState({ connections: new Map() } as never);
        }
    });
});
