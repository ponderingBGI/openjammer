/** A plugin that stopped is said on the timeline, from what the engine says of it (`plugins`). */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { CorePlugin } from '../../../core/coreLive';
import { useCoreLive } from '../../../core/coreLiveStore';
import type { Arrangement } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { TimelineNotices } from '../TimelineNotices';
import { TrackLaneView } from '../TrackLaneView';

beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
    cleanup();
    useCoreLive.setState({ plugins: {} });
    useArrangementStore.getState().setArrangement(null);
});

const plugin = (node: string, state: CorePlugin['state']): CorePlugin => ({ node, kind: 'clap.x.synth', state, latency: 0, late: 0, editor: false, confined: true, said: '' });
const song: Arrangement = {
    name: 'Set',
    tempoBpm: 120,
    ppq: 960,
    timeSignature: [4, 4],
    graph: { nodes: [{ ref: 'synth', type: 'instrument', data: {} }], connections: [] },
    sources: { notes: { id: 'notes', kind: 'midi', name: 'Notes', notes: [], lengthTick: 960 } },
    tracks: [{ id: 'track-1', name: 'Track 1', ref: 'synth', clips: [{ id: 'clip-1', sourceId: 'notes', startTick: 0, lengthTick: 960 }] }],
};

it('counts the stopped plugins over the field, and no others', () => {
    useArrangementStore.getState().setArrangement(song);
    useCoreLive.setState({ plugins: { synth: plugin('synth', 'running'), verb: plugin('verb', 'held') } });
    const { container } = render(<TimelineNotices />);
    const said = () => container.querySelector('.arrangement-notices__chip .oj-chip__label')?.textContent;
    expect(said()).toBeUndefined();
    act(() => useCoreLive.setState({ plugins: { synth: plugin('synth', 'stopped') } }));
    expect(said()).toBe('1 plugin stopped');
    act(() => useCoreLive.setState({ plugins: { synth: plugin('synth', 'stopped'), verb: plugin('verb', 'stopped') } }));
    expect(said()).toBe('2 plugins stopped');
});

it('marks the clips of the track the stopped plugin plays, until it runs again', () => {
    const { container } = render(<TrackLaneView track={song.tracks[0]!} arrangement={song} pxPerTick={1} visibleStartTick={0} visibleEndTick={10_000} laneHeight={72} openHeight={300} />);
    const marked = () => container.querySelectorAll('.arrangement-clip.is-faulted').length;
    act(() => useCoreLive.setState({ plugins: { verb: plugin('verb', 'stopped') } }));
    expect(container.querySelectorAll('.arrangement-clip')).toHaveLength(1);
    expect(marked()).toBe(0);
    act(() => useCoreLive.setState({ plugins: { synth: plugin('synth', 'stopped') } }));
    expect(marked()).toBe(1);
    act(() => useCoreLive.setState({ plugins: { synth: plugin('synth', 'running') } }));
    expect(marked()).toBe(0);
});
