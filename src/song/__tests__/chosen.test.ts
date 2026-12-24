import { afterEach, describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useGraphStore } from '../../store/graphStore';
import { chosenClipIds, chosenInSong, chosenLane } from '../chosen';

const start = useEditingContextStore.getState();
const choose = (selection: Partial<(typeof start)['viewports']['arrangement']['selection']>) => {
    const { arrangement } = start.viewports;
    useEditingContextStore.setState({ viewports: { ...start.viewports, arrangement: { ...arrangement, selection: { ...arrangement.selection, ...selection } } } });
};

afterEach(() => {
    useEditingContextStore.setState(start, true);
    useTrackLaneViewStore.setState({ inside: null });
    useArrangementStore.setState({ arrangement: null });
    useGraphStore.setState({ selectedNodeIds: new Set() });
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

describe('one thing is chosen at a time', () => {
    const cards = () => [...useGraphStore.getState().selectedNodeIds];

    it.each([['clips', { clipIds: ['a'] }], ['notes', { noteIds: ['n'] }], ['a lane', { trackIds: ['t'] }], ['points of a line', { automationPointIds: ['p'] }], ['a section', { sectionIds: ['s'] }], ['a stretch of time', { timeRange: { fromTick: 0, toTick: 960, trackIds: ['t'] } }]])('%s let go of the card, and a card of them', (_, selection) => {
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        useEditingContextStore.getState().setSelection('arrangement', selection);
        expect(cards()).toEqual([]);
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        expect(cards()).toEqual(['synth']);
        expect(useEditingContextStore.getState().viewports.arrangement.selection).toEqual({ clipIds: [], noteIds: [], trackIds: [], automationPointIds: [], sectionIds: [], timeRange: null });
    });

    it('letting go on one side leaves the other alone', () => {
        choose({ clipIds: ['a'] });
        useGraphStore.getState().clearSelection();
        expect(chosenInSong()).toEqual({ clipIds: ['a'] });
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        useEditingContextStore.getState().clearSelection('arrangement');
        expect(cards()).toEqual(['synth']);
    });
});

describe('the lane that is chosen', () => {
    const song = { name: 'Song', tempoBpm: 120, ppq: 960, graph: { nodes: [], connections: [] }, tracks: ['one', 'two'].map((id) => ({ id, ref: id, clips: ['a', 'b'].map((clip) => ({ id: `${id}-${clip}`, sourceId: 's', startTick: 0, lengthTick: 960 })) })) };

    it('is the one whose head, or whose clips, or the inside of whose clip was chosen', () => {
        useArrangementStore.setState({ arrangement: song });
        expect(chosenLane()).toBeUndefined();
        useTrackLaneViewStore.setState({ inside: { trackId: 'one', clipId: 'one-a' } });
        expect(chosenLane()).toBe('one');
        choose({ clipIds: ['two-a', 'two-b'] });
        expect(chosenLane()).toBe('two');
        choose({ clipIds: ['one-a', 'two-b'] });
        expect(chosenLane()).toBeUndefined();
        choose({ trackIds: ['one'] });
        expect(chosenLane()).toBe('one');
        choose({ trackIds: ['one', 'two'] });
        expect(chosenLane()).toBeUndefined();
        choose({ clipIds: ['one-a'] });
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        expect(chosenLane()).toBeUndefined();
    });

    it('takes a new effect unless whole clips are chosen, which take it alone', () => {
        const clipIds = ['a', 'b'];
        choose({ clipIds });
        expect(chosenClipIds()).toEqual(clipIds);
        useTrackLaneViewStore.setState({ inside: { trackId: 't', clipId: 'a' } });
        expect(chosenClipIds()).toEqual([]);
        useTrackLaneViewStore.setState({ inside: null });
        choose({ trackIds: ['t'] });
        expect([chosenClipIds(), chosenLane()]).toEqual([[], 't']);
        choose({ clipIds });
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        expect(chosenClipIds()).toEqual([]);
        useGraphStore.setState({ selectedNodeIds: new Set() });
    });
});
