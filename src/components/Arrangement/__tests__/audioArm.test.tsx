/**
 * A page hears no input (`?core=web`): a track that records sound offers no
 * arm there, and one that records notes still does.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TrackLaneView } from '../TrackLaneView';
import type { Arrangement } from '../../../song/types';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';

beforeAll(() => {
    class TestResizeObserver { observe() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    _resetCoreModeForTests();
});

function at(address: string) {
    window.history.replaceState(null, '', address);
    _resetCoreModeForTests();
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
    return render(<TrackLaneView track={arrangement.tracks[0]!} arrangement={arrangement} pxPerTick={1} visibleStartTick={0} visibleEndTick={10_000} />);
}

describe('the arm of a track', () => {
    it('is there for sound on the desktop core', () => {
        at('/?core=1');
        lane('audio.recorder');
        expect(screen.getByRole('button', { name: 'Arm Vox for audio recording' })).toBeInTheDocument();
    });

    it('is not offered for sound in a page, which hears no input', () => {
        at('/?core=web');
        lane('audio.recorder');
        expect(screen.queryByRole('button', { name: /Arm Vox/ })).toBeNull();
    });

    it('is there for notes in a page', () => {
        at('/?core=web');
        lane('instrument');
        expect(screen.getByRole('button', { name: 'Arm Vox for MIDI recording' })).toBeInTheDocument();
    });
});
