/** The dock and the timeline's add-on: put in it comes up, taken out it leaves, and the engine's first word moves nothing. */

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useAddons } from '../../../core/addons';
import type { Addon } from '../../../core/protocol';
import { useUiViewStore } from '../../../store/uiViewStore';
import { useTimelineAddon } from '../dockMotion';

const says = (on: boolean) => act(() => useAddons.setState({ addons: [{ id: 'timeline', on } as Addon] }));
const open = () => useUiViewStore.getState().dockOpen;

beforeEach(() => {
    localStorage.clear();
    useAddons.setState({ addons: [], always: false });
    useUiViewStore.setState({ surface: 'canvas', dockOpen: true });
});
afterEach(cleanup);

it('put in, it comes up; taken out, it leaves', () => {
    const { result } = renderHook(useTimelineAddon);
    says(true);
    says(false);
    expect([open(), result.current.timeline]).toEqual([false, false]);
    says(true);
    expect([open(), result.current.dockShown]).toEqual([true, true]);
});

it('a page that remembers it as out keeps the dock as it was left once the engine says it is in', () => {
    localStorage.setItem('openjammer.addons.out', 'timeline');
    useUiViewStore.setState({ dockOpen: false });
    renderHook(useTimelineAddon);
    says(true);
    expect(open()).toBe(false);
});

it('a page that remembers it as out shows nothing of an open dock until the engine has said', () => {
    localStorage.setItem('openjammer.addons.out', 'timeline');
    const { result } = renderHook(useTimelineAddon);
    expect([open(), result.current.dockShown]).toEqual([true, false]);
    says(true);
    expect([open(), result.current.dockShown]).toEqual([true, true]);
});
