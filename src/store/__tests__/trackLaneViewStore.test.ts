import { beforeEach, describe, expect, it } from 'vitest';
import { useTrackLaneViewStore } from '../trackLaneViewStore';

describe('trackLaneViewStore', () => {
    beforeEach(() => useTrackLaneViewStore.setState(useTrackLaneViewStore.getInitialState(), true));

    it('goes from one clip into another, and out, and the heights of the lanes stay as they were set', () => {
        const store = useTrackLaneViewStore.getState();
        store.setLaneHeight('track-1', 136);
        store.enterClip('track-1', 'clip-1', 960);
        expect(useTrackLaneViewStore.getState().inside).toEqual({ trackId: 'track-1', clipId: 'clip-1', atTick: 960 });
        store.enterClip('track-2', 'clip-2');
        expect(useTrackLaneViewStore.getState().inside).toMatchObject({ trackId: 'track-2', clipId: 'clip-2' });
        store.leaveClip();
        expect(useTrackLaneViewStore.getState()).toMatchObject({ inside: null, laneHeights: { 'track-1': 136 } });
    });

    it('stays where it is when the clip one is inside of is entered again', () => {
        const store = useTrackLaneViewStore.getState();
        store.enterClip('track-1', 'clip-1', 960);
        const { inside } = useTrackLaneViewStore.getState();
        store.enterClip('track-1', 'clip-1', 0);
        expect(useTrackLaneViewStore.getState().inside).toBe(inside);
    });

    it('looks at other pitches only inside a clip', () => {
        const store = useTrackLaneViewStore.getState();
        store.lookInside({ pitches: { lo: 40, hi: 60 } });
        expect(useTrackLaneViewStore.getState().openLanes).toEqual({});
        store.enterClip('track-1', 'clip-1');
        useTrackLaneViewStore.setState({ openLanes: { 'track-1': { clipId: 'clip-1', at: 1 } } });
        store.lookInside({ pitches: { lo: 40, hi: 60 } });
        store.lookInside({ drums: true });
        expect(useTrackLaneViewStore.getState().openLanes['track-1']).toEqual({ clipId: 'clip-1', at: 1, pitches: { lo: 40, hi: 60 }, drums: true });
    });

    it('opens with headers of 148', () => {
        expect(useTrackLaneViewStore.getState().headerWidth).toBe(148);
    });

    it('clamps one/all lane heights and the header width', () => {
        const store = useTrackLaneViewStore.getState();
        store.setLaneHeight('a', 2);
        store.setAllLaneHeights(['a', 'b'], 2000);
        store.setHeaderWidth(999);
        expect(useTrackLaneViewStore.getState()).toMatchObject({ laneHeights: { a: 1200, b: 1200 }, headerWidth: 320 });
        store.setHeaderWidth(1);
        expect(useTrackLaneViewStore.getState().headerWidth).toBe(120);
    });
});
