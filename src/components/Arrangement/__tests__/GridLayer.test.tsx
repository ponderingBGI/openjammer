import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GridLayer } from '../GridLayer';
import { timebase } from '../../../song/time';

afterEach(() => vi.restoreAllMocks());

it('is painted anew in the colours of another theme', () => {
    const asked = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    render(<GridLayer width={400} height={100} scrollLeft={0} pxPerTick={0.1} timebase={timebase({ ppq: 960, timeSignature: [4, 4], tempoBpm: 120 })} gridUnit="none" sections={[]} />);
    const before = asked.mock.calls.length;
    act(() => { window.dispatchEvent(new CustomEvent('openjammer:theme-change', { detail: 'light' })); });
    expect(asked.mock.calls.length).toBe(before + 1);
});
