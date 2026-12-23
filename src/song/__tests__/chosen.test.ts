import { afterEach, describe, expect, it } from 'vitest';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { chosenInSong } from '../chosen';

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
});
