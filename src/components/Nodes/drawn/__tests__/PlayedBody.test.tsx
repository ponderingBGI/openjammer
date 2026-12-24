/** The card of a recorded instrument under a hand, and under what a cable brings it. */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../../../engine/types';
import { installCoreKeys } from '../../../../core/coreKeys';
import { useCoreRuntime } from '../../../../core/coreRuntime';
import type { CoreSession } from '../../../../core/CoreSession';
import type { CoreValueHub } from '../../../../core/coreValues';
import { CORE_DRIVEN_KEY } from '../../../../core/nodeKeys';
import { BODIES } from '../bodies';
import { PlayedBody } from '../PlayedBody';

let sent: string[];
let detach: () => void;
let tell: ((said: string) => void) | undefined;
beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    detach = installCoreKeys({ note: async (line: string) => (sent.push(line), { ok: true, lines: [], reasons: [] }) } as unknown as CoreSession);
    const hub = { listening: () => true, get: () => '0', subscribe: (_: string, listener: typeof tell) => { tell = listener; return () => { tell = undefined; }; } };
    act(() => { useCoreRuntime.setState({ hub: hub as unknown as CoreValueHub }); });
});
afterEach(() => {
    cleanup();
    detach();
    act(() => { useCoreRuntime.setState({ hub: null }); });
    vi.useRealTimers();
});

function played(kind: string) {
    const node = { id: 'v', data: { [CORE_DRIVEN_KEY]: { notes: 'song.notes' } } } as unknown as GraphNode;
    const { container, unmount } = render(<PlayedBody node={node} body={BODIES[kind]!} />);
    return { svg: container.querySelector('svg')!, unmount };
}
const at = (clientX: number, clientY: number, more = {}) => ({ clientX, clientY, pointerId: 1, button: 0, buttons: 1, ...more });
/** What was sent to the engine: which key began or ended. */
const keys = (what: 'on' | 'off') => sent.map((line) => line.split(' ')).filter((words) => words.includes(what)).map((words) => Number(words[words.indexOf(what) + 1]));
const lit = (svg: SVGSVGElement, make: string) => [...svg.querySelectorAll<SVGPathElement>(`.kind-toy__${make}`)].filter((path) => Number(path.style.getPropertyValue('--lit')) > 0.05).length;

describe('a guitar on its card', () => {
    it('is strummed by a hand that goes over the strings, says its chord, and rings on when the hand has gone', () => {
        const { svg } = played('instrument.acoustic-guitar');
        fireEvent.pointerMove(svg, at(60, 2, { buttons: 0 }));
        const name = svg.querySelector('text')!.textContent!;
        expect(name).toMatch(/^[A-G]m?$/);
        fireEvent.pointerDown(svg, at(60, 8));
        fireEvent.pointerMove(svg, at(60, 100));
        expect(keys('on')).toHaveLength(6);
        expect(keys('off')).toEqual([]);
        fireEvent.pointerUp(svg, at(60, 100));
        act(() => { vi.advanceTimersByTime(800); });
        expect(keys('off')).toEqual([]);
        act(() => { vi.advanceTimersByTime(1200); });
        expect([...keys('off')].sort()).toEqual([...keys('on')].sort());
    });

    it('has one note at a time on a string: struck again, the last one ends first', () => {
        const { svg } = played('instrument.acoustic-guitar');
        for (let i = 0; i < 2; i++) { fireEvent.pointerDown(svg, at(60, 8)); fireEvent.pointerUp(svg, at(60, 8)); }
        const [first, second] = keys('on');
        expect(second).toBe(first);
        expect(keys('off')).toEqual([first]);
    });

    it('lets go of what still rings when the card goes', () => {
        const { svg, unmount } = played('instrument.acoustic-guitar');
        fireEvent.pointerDown(svg, at(60, 8));
        fireEvent.pointerUp(svg, at(60, 8));
        unmount();
        expect(keys('off')).toEqual(keys('on'));
    });
});

it('a violin sounds for as long as the hand is on it', () => {
    const { svg } = played('instrument.violin');
    fireEvent.pointerDown(svg, at(60, 82));
    expect(keys('on')).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(4000); });
    expect(keys('off')).toEqual([]);
    fireEvent.pointerUp(svg, at(60, 82));
    expect(keys('off')).toEqual(keys('on'));
});

it('a piano shows what a cable plays on it, and what a hand holds beside that stays down', () => {
    const { svg } = played('instrument.piano');
    act(() => { tell!('1 60 +60:100'); vi.advanceTimersByTime(120); });
    expect(lit(svg, 'ivory')).toBe(1);
    fireEvent.pointerDown(svg, at(200, 98));
    act(() => { tell!('1'); vi.advanceTimersByTime(600); });
    expect(lit(svg, 'ivory')).toBe(1);
    fireEvent.pointerUp(svg, at(200, 98));
    act(() => { vi.advanceTimersByTime(3000); });
    expect(lit(svg, 'ivory')).toBe(0);
});
