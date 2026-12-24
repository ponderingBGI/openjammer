import { afterEach, describe, expect, it } from 'vitest';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useGraphStore } from '../../store/graphStore';
import { chosenInSong, choseInSongLast, clipsChosenLast, laneChosenLast } from '../chosen';

const start = useEditingContextStore.getState();
const choose = (selection: Partial<(typeof start)['viewports']['arrangement']['selection']>) => {
    const { arrangement } = start.viewports;
    useEditingContextStore.setState({ viewports: { ...start.viewports, arrangement: { ...arrangement, selection: { ...arrangement.selection, ...selection } } } });
};

afterEach(() => {
    useEditingContextStore.setState(start, true);
    useTrackLaneViewStore.setState({ inside: null });
});

describe('what is chosen on the timeline', () => {
    it('is the notes, else the clip one is inside of, else the clips', () => {
        expect(chosenInSong()).toBeUndefined();
        choose({ clipIds: ['a', 'b'] });
        expect(chosenInSong()).toEqual({ clipIds: ['a', 'b'] });
        useTrackLaneViewStore.setState({ inside: { trackId: 't', clipId: 'c' } });
        expect(chosenInSong()).toEqual({ clipIds: ['c'] });
        choose({ noteIds: ['n'], clipIds: ['c'] });
        expect(chosenInSong()).toEqual({ noteIds: ['n'] });
    });

    it('is what was chosen last, until a card is, or nothing there is chosen any more', () => {
        expect(choseInSongLast()).toBe(false);
        choose({ clipIds: ['a'] });
        expect(choseInSongLast()).toBe(true);
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        expect(choseInSongLast()).toBe(false);
        choose({ clipIds: ['b'] });
        expect(choseInSongLast()).toBe(true);
        choose({ clipIds: [] });
        expect(choseInSongLast()).toBe(false);
        useGraphStore.setState({ selectedNodeIds: new Set() });
    });

    it('is where a new effect goes: the clips, until a head, a card or the inside of one is', () => {
        const clipIds = ['a', 'b'];
        choose({ clipIds });
        expect(clipsChosenLast()).toEqual(clipIds);
        useTrackLaneViewStore.setState({ inside: { trackId: 't', clipId: 'a' } });
        expect(clipsChosenLast()).toEqual([]);
        useTrackLaneViewStore.setState({ inside: null });
        choose({ clipIds, trackIds: ['t'] });
        expect([clipsChosenLast(), laneChosenLast()]).toEqual([[], 't']);
        choose({ clipIds: ['b'], trackIds: ['t'] });
        expect([clipsChosenLast(), laneChosenLast()]).toEqual([['b'], undefined]);
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        expect(clipsChosenLast()).toEqual([]);
        useGraphStore.setState({ selectedNodeIds: new Set() });
    });
});
