import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { GraphNode } from '../../../engine/types';
import { PlayPanel, VoicesPanel } from '../CoreLiveFaces';
import { attachCoreLive, useCoreLive } from '../../../core/coreLiveStore';
import type { CoreSession } from '../../../core/CoreSession';
import { installCoreKeys, playedNode, pressKey, pressPedal, releaseKey, releasePedal, setKeysMode, setKeysModes, useCoreKeys } from '../../../core/coreKeys';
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

    it('shows the letters on the keyboard they play, and on no other', () => {
        const a = node('a', 'midi.in');
        const b = node('b', 'keys.in');
        const kinds: Record<string, string> = { a: 'midi.in', b: 'keys.in' };
        setKeysModes(new Map([['b', 2]]));
        setKeysMode(2);
        const off = installCoreKeys({} as CoreSession, () => playedNode(new Set(), (id) => kinds[id]), () => () => {});
        const letters = (n: GraphNode, kind: string) => {
            const { container, unmount } = render(<PlayPanel node={n} kind={kind} />);
            const there = container.querySelector('.core-piano')!.textContent!.includes('Z');
            unmount();
            return there;
        };
        try {
            expect(letters(b, 'keys.in')).toBe(true);
            useCoreKeys.setState({ playing: 'a' });
            expect(letters(b, 'keys.in')).toBe(false);
            expect(letters(a, 'midi.in')).toBe(true);
            // Play on a node that is gone takes nothing: the mode's plays again.
            useCoreKeys.setState({ playing: 'gone' });
            expect(letters(b, 'keys.in')).toBe(true);
        } finally {
            off();
        }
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

    it('an instrument fed by one row lists the keys held on that row, whatever the octave now, and others\' too', () => {
        const sent: string[] = [];
        const listeners = new Map<string, (...args: unknown[]) => void>();
        const session = {
            status: 'closed',
            note: async (line: string) => (sent.push(line), { ok: true, lines: [], reasons: [] }),
            on: (event: string, listener: (...args: unknown[]) => void) => (listeners.set(event, listener), () => listeners.delete(event)),
        } as unknown as CoreSession;
        const off = installCoreKeys(session, () => null, () => () => {});
        const detach = attachCoreLive(session);
        try {
            const lead = { ...node('lead', 'audio.poly'), data: { [CORE_KIND_KEY]: 'audio.poly', coreDriven: { notes: 'split.row1' } } } as unknown as GraphNode;
            const { container } = render(<VoicesPanel node={lead} />);
            const sounds = () => container.querySelector('.core-voices__notes')!.textContent;
            // Row 1's Q at the first octave; the octave then moves: it sounds on.
            act(() => pressKey('split', 72, 0.8, 1));
            expect(sounds()).not.toBe('silent');
            act(() => useCoreKeys.setState({ octave: 1 }));
            expect(sounds()).not.toBe('silent');
            // The same key on row 2 is not row 1's, and its key-up leaves row 1's.
            act(() => pressKey('split', 72, 0.8, 2));
            act(() => releaseKey('split', 72, 1));
            expect(sounds()).toBe('silent');
            expect(useCoreKeys.getState().down.split).toEqual([72]);
            act(() => releaseKey('split', 72, 2));
            // Another client: any key it says on row 1, and its row 2 key-up leaves row 1's.
            const played = listeners.get('played')!;
            act(() => played('split', 'on 60 1 row=1'));
            act(() => played('split', 'on 60 1 row=2'));
            act(() => played('split', 'off 60 row=2'));
            expect(sounds()).not.toBe('silent');
            expect(useCoreLive.getState().heldByOthers.split).toEqual([60]);
            act(() => played('split', 'off 60'));
            expect(sounds()).toBe('silent');
            expect(useCoreLive.getState().heldByOthers.split).toEqual([]);
        } finally {
            detach();
            off();
            useCoreKeys.setState({ octave: 0 });
        }
    });
});
