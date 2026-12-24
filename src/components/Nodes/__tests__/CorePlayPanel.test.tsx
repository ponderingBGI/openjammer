import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { GraphNode } from '../../../engine/types';
import { PlayPanel, VoicesPanel } from '../CoreLiveFaces';
import { attachCoreLive, useCoreLive } from '../../../core/coreLiveStore';
import type { CoreSession } from '../../../core/CoreSession';
import { installCoreKeys, pressKey, pressPedal, releaseKey, releasePedal, setKeysDrums, setKeysMode, setKeysModes, setKeysRows, useCoreKeys } from '../../../core/coreKeys';
import { CORE_KIND_KEY } from '../../../core/nodeKeys';
import { useAudioStore } from '../../../store/audioStore';
import { useGraphStore } from '../../../store/graphStore';

const node = (id: string, kind: string) => ({ id, type: 'core', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: kind } }) as unknown as GraphNode;

describe('the Play panel', () => {
    afterEach(() => {
        cleanup();
        useCoreKeys.setState({ modes: new Map(), rows: new Map(), drums: new Map() });
        useAudioStore.getState().setCurrentMode(1);
    });

    it('nudges the number that switches it on for a letter no keyboard was on for', () => {
        const nudged: Element[] = [];
        const had = Element.prototype.animate;
        Element.prototype.animate = function (this: Element) {
            nudged.push(this);
            return {} as Animation;
        };
        useCoreKeys.setState({ missed: 3 });
        try {
            const { getByRole } = render(<PlayPanel node={node('a', 'keys.in')} kind="keys.in" />);
            expect(nudged).toEqual([]);
            act(() => useCoreKeys.setState({ missed: 4 }));
            expect(nudged).toEqual([getByRole('button', { name: /Play a/ })]);
            // Another patch counts from the start.
            act(() => useCoreKeys.setState({ missed: 0 }));
            expect(nudged).toHaveLength(1);
            act(() => useCoreKeys.setState({ missed: 1 }));
            expect(nudged).toHaveLength(2);
        } finally {
            Element.prototype.animate = had;
            useCoreKeys.setState({ missed: 0 });
        }
    });

    it('shows the letters on the keys for a moment after one was pressed for nothing', () => {
        vi.useFakeTimers();
        useCoreKeys.setState({ missed: 0 });
        try {
            const { container } = render(<PlayPanel node={node('a', 'keys.in')} kind="keys.in" />);
            const letters = () => container.querySelector('.core-piano')!.textContent!.includes('Z');
            expect(letters()).toBe(false);
            act(() => useCoreKeys.setState({ missed: 1 }));
            expect(letters()).toBe(true);
            act(() => { vi.advanceTimersByTime(2000); });
            act(() => useCoreKeys.setState({ missed: 2 }));
            act(() => { vi.advanceTimersByTime(2000); });
            expect(letters(), 'the second letter keeps them there').toBe(true);
            act(() => { vi.advanceTimersByTime(1000); });
            expect(letters()).toBe(false);
        } finally {
            vi.useRealTimers();
            useCoreKeys.setState({ missed: 0 });
        }
    });

    it('shows the letters on the keyboard they play, and on no other', () => {
        const a = node('a', 'keys.in');
        const b = node('b', 'keys.in');
        const off = installCoreKeys({} as CoreSession);
        setKeysModes(new Map([['b', 2], ['a', 3]]));
        setKeysMode(2);
        const letters = (n: GraphNode, kind: string) => {
            const { container, unmount } = render(<PlayPanel node={n} kind={kind} />);
            const there = container.querySelector('.core-piano')!.textContent!.includes('Z');
            unmount();
            return there;
        };
        try {
            expect(letters(b, 'keys.in')).toBe(true);
            expect(letters(a, 'keys.in')).toBe(false);
            // While it hits drums they stand there.
            act(() => setKeysDrums(new Map([['b', { card: 'kit', keys: [36] }]])));
            expect(letters(b, 'keys.in')).toBe(false);
            act(() => setKeysDrums(new Map()));
            setKeysMode(3);
            expect(letters(b, 'keys.in')).toBe(false);
            expect(letters(a, 'keys.in')).toBe(true);
            // Off: no letter is a note, and none is shown as one.
            setKeysMode(1);
            expect(letters(a, 'keys.in')).toBe(false);
        } finally {
            off();
        }
    });

    it('lets the pedal its pointer holds go when the rows give way to the piano, and not the one the keys hold', () => {
        const sent: string[] = [];
        const session = { note: async (line: string) => (sent.push(line), { ok: true, lines: [], reasons: [] }) } as unknown as CoreSession;
        const off = installCoreKeys(session);
        try {
            const split = node('split', 'keys.in');
            setKeysRows(new Map([['split', '1']]));
            const { container } = render(<PlayPanel node={split} kind="keys.in" />);
            fireEvent.pointerDown(container.querySelector('[data-core-pedal]')!);
            expect(useCoreKeys.getState().pedal).toBe('split');
            // The last row wire goes while the pointer holds Space: the piano
            // takes the rows' place, and no pointer-up will reach the pedal.
            act(() => setKeysRows(new Map()));
            expect(container.querySelector('[data-core-pedal]')).toBeNull();
            expect(useCoreKeys.getState().pedal).toBeNull();
            expect(sent.at(-1)).toBe('note split cc 64 0');
            // Space on the computer holds a pedal the face never took: it stays.
            act(() => setKeysRows(new Map([['split', '1']])));
            pressPedal('split');
            act(() => setKeysRows(new Map()));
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
        const off = installCoreKeys(session);
        try {
            const split = node('split', 'keys.in');
            setKeysRows(new Map([['split', '1']]));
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
        const off = installCoreKeys(session);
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
