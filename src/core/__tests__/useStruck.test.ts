import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useCoreRuntime } from '../coreRuntime';
import type { CoreValueHub } from '../coreValues';
import { useStruck } from '../useStruck';

/** A hub whose one listener is told what the engine says. */
function listening(from: string | undefined, node = 'kit', stands?: string) {
    let tell: ((said: string | undefined) => void) | undefined;
    let ref: string | undefined;
    const hub = { listening: () => stands !== undefined, get: () => stands, subscribe: (of: string, listener: typeof tell) => { ref = of; tell = listener; return () => { tell = undefined; }; } };
    act(() => { useCoreRuntime.setState({ hub: hub as unknown as CoreValueHub }); });
    const heard: [number, number][] = [];
    const hear = (key: number, velocity: number) => { heard.push([key, Math.round(velocity * 127)]); };
    const { unmount } = renderHook(() => { useStruck(node, from, hear); });
    return { say: (said: string) => tell?.(said), heard, ref: () => ref, isHeard: () => Boolean(tell), unmount };
}

afterEach(() => { act(() => { useCoreRuntime.setState({ hub: null }); }); });

describe('the notes that come into a node', () => {
    it('are heard once each, short ones too, and not those from before it looked', () => {
        const { say, heard, unmount, isHeard } = listening('beat.notes');
        say('2 38 +36:90 +38:100');
        expect(heard).toEqual([]);
        // Two in one look, the first over already; then one that is let go, which is no news.
        say('4 42 +36:90 +38:100 +36:127 +42:60');
        say('4 +36:90 +38:100 +36:127 +42:60');
        expect(heard).toEqual([[36, 127], [42, 60]]);
        // The engine began again.
        say('0');
        say('1 49 +49:127');
        expect(heard.slice(2)).toEqual([[49, 127]]);
        unmount();
        expect(isHeard()).toBe(false);
    });

    it('are heard from the first on when the output was followed already, as a cable does', () => {
        const { say, heard } = listening('keys.notes', 'kit', '2 +36:90 +38:100');
        say('3 42 +36:90 +38:100 +42:64');
        expect(heard).toEqual([[42, 64]]);
    });

    it('come from beside it, inside a group too, and from nowhere when nothing is wired', () => {
        const inside = listening('beat.notes', 'band/kit');
        expect(inside.ref()).toBe('band/beat.notes');
        inside.unmount();
        expect(listening(undefined).ref()).toBeUndefined();
    });
});
