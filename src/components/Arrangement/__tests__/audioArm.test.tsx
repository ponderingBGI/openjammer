/**
 * A page (`?core=web`) records no sound through a recorder: the ring of tools
 * of a track that has one has no "Record into it" there, and one of a
 * microphone or of notes still does. An armed track says so on its head.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TrackLaneView } from '../TrackLaneView';
import { laneTools } from '../laneTools';
import type { Arrangement } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';

beforeAll(() => {
    class TestResizeObserver { observe() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
    cleanup();
    useArrangementStore.setState({ arrangement: null, armedTrackIds: [] });
    window.history.replaceState(null, '', '/');
});

function at(address: string) {
    window.history.replaceState(null, '', address);
}

function lane(type: string) {
    const arrangement: Arrangement = {
        name: 'Untitled song',
        tempoBpm: 120,
        ppq: 960,
        timeSignature: [4, 4],
        graph: { nodes: [{ ref: 'voice', type, data: type === 'instrument' ? { instrumentId: 'karplus-nylon' } : {} }], connections: [] },
        tracks: [{ id: 'track-1', name: 'Vox', ref: 'voice', clips: [] }],
    };
    useArrangementStore.setState({ arrangement });
    useEditingContextStore.getState().setSelection('arrangement', { trackIds: ['track-1'] });
    return render(<TrackLaneView track={arrangement.tracks[0]!} arrangement={arrangement} pxPerTick={1} visibleStartTick={0} visibleEndTick={10_000} laneHeight={72} openHeight={300} />);
}

const arm = () => laneTools().find((tool) => tool.id === 'arm');

describe('the arm of a track', () => {
    it('is there for sound on the desktop core', () => {
        at('/?core=1');
        lane('audio.recorder');
        expect(arm()?.hint.hint).toBe('Record into it');
    });

    it('is there for a microphone in a page', () => {
        at('/?core=web');
        lane('audio.in');
        expect(arm()?.hint.hint).toBe('Record into it');
    });

    it('is not offered for a recorder in a page, which takes nothing there', () => {
        at('/?core=web');
        lane('audio.recorder');
        expect(arm()).toBeUndefined();
    });

    it('can still be disarmed in a page when the project came armed', () => {
        at('/?core=web');
        useArrangementStore.setState({ armedTrackIds: ['track-1'] });
        const armTrack = vi.spyOn(useArrangementStore.getState(), 'armTrack').mockImplementation((trackId, on) => {
            useArrangementStore.setState({ armedTrackIds: on ? [trackId] : [] });
            return { ok: true };
        });
        lane('audio.recorder');
        fireEvent.click(screen.getByRole('button', { name: 'Disarm Vox for audio recording' }));
        expect(armTrack).toHaveBeenCalledWith('track-1', false);
        // Disarmed, there is no arm that it could not use again.
        expect(screen.queryByRole('button', { name: /arm Vox/i })).toBeNull();
        expect(arm()).toBeUndefined();
        armTrack.mockRestore();
    });

    it('is there for notes in a page', () => {
        at('/?core=web');
        lane('instrument');
        expect(arm()?.hint.hint).toBe('Record into it');
    });
});
