/**
 * U6, on the lane — the track says it has no instrument, before Play.
 *
 * FH-1 drew a clip, drew three notes, pressed Play and got silence plus a chip
 * blaming the audio engine. The cause was on the track she was looking at: its
 * `ref` named nothing, so `conduct` skipped it. The only report was a console
 * line, and the header showed the raw ref as if it were an instrument name.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { getHintState } from '@openjammer/oj-ui';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { laneTools } from '../laneTools';
import { TrackLaneView } from '../TrackLaneView';
import type { Arrangement } from '../../../song/types';

beforeAll(() => {
    class TestResizeObserver { observe() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(cleanup);

function song(bound: boolean): Arrangement {
    return {
        name: 'Untitled song',
        tempoBpm: 120,
        ppq: 960,
        timeSignature: [4, 4],
        graph: bound
            ? { nodes: [{ ref: 'voice', type: 'instrument', data: { instrumentId: 'karplus-nylon' } }], connections: [] }
            : { nodes: [], connections: [] },
        tracks: [{ id: 'track-1', name: 'Track 1', ref: bound ? 'voice' : 'track-1', clips: [] }],
    };
}

function lane(bound: boolean) {
    const arrangement = song(bound);
    return render(
        <TrackLaneView track={arrangement.tracks[0]!} arrangement={arrangement} pxPerTick={1} visibleStartTick={0} visibleEndTick={10_000} laneHeight={72} openHeight={300} />,
    );
}

describe('an unbound track', () => {
    it('asks for one, instead of showing its raw ref', () => {
        lane(false);
        expect(screen.getByRole('button', { name: 'Choose an instrument for Track 1' })).toHaveTextContent('Choose instrument');
        expect(screen.queryByText('track-1')).toBeNull();
    });

    it('says why, on hover', () => {
        lane(false);
        fireEvent.pointerEnter(screen.getByRole('button', { name: 'Choose an instrument for Track 1' }), { pointerType: 'mouse' });
        expect(getHintState().target?.hint).toBe('No instrument yet');
    });

    /*
     * Mute, solo, level and automation act on a voice. There isn't one. Offering
     * them is a control for nothing.
     */
    it('offers no controls for a voice that does not exist', () => {
        lane(false);
        expect(screen.queryByRole('button', { name: /^Mute/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Solo/ })).toBeNull();
        expect(screen.queryByRole('slider')).toBeNull();
        // Its ring has what a track without a voice can do: be recorded into, before it has an instrument, and go.
        useArrangementStore.setState({ arrangement: song(false) });
        useEditingContextStore.getState().setSelection('arrangement', { trackIds: ['track-1'] });
        expect(laneTools().map((tool) => tool.id)).toEqual(['arm', 'remove']);
        useArrangementStore.setState({ arrangement: null });
    });

    it('goes to its card on the canvas, where an instrument is wired', async () => {
        const { useGraphStore } = await import('../../../store/graphStore');
        const { useUiViewStore } = await import('../../../store/uiViewStore');
        const { songId } = await import('../../../core/coreSongNotes');
        const selectNode = vi.spyOn(useGraphStore.getState(), 'selectNode');
        lane(false);
        useUiViewStore.setState({ surface: 'arrangement' });

        fireEvent.click(screen.getByRole('button', { name: 'Choose an instrument for Track 1' }));

        expect(selectNode.mock.calls).toEqual([[songId('track-1')]]);
        expect(useUiViewStore.getState().surface).toBe('canvas');
    });
});

describe('a bound track', () => {
    it('shows its name and its full control row', () => {
        lane(true);
        expect(screen.getByText('Track 1')).toBeInTheDocument();
        expect(screen.queryByText('Choose instrument')).toBeNull();
        expect(screen.getByRole('button', { name: /^Mute/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^Solo/ })).toBeInTheDocument();
        expect(screen.getByRole('slider', { name: 'Track 1 level' })).toBeInTheDocument();
        expect(screen.getByRole('slider', { name: 'Track 1 pan' })).toBeInTheDocument();
    });
});
