import { beforeEach, describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { takenDown, takenUp } from '../takenNotes';

const drawn = () => useArrangementStore.getState().ghostNotes.map(({ trackId, pitch, tick, endTick }) => [trackId, pitch, tick, endTick]);

describe('the notes of a take that runs', () => {
    beforeEach(() => useArrangementStore.setState({ ghostNotes: [] }));

    it('are as long as their keys are held, on each track that takes them', () => {
        takenDown(['bass', 'pad'], 60, 960);
        takenDown(['bass'], 64, 1200);
        takenUp(60, 1440);
        expect(drawn()).toEqual([['bass', 60, 960, 1440], ['pad', 60, 960, 1440], ['bass', 64, 1200, undefined]]);
        takenUp(null, 1500);
        expect(drawn().at(-1)).toEqual(['bass', 64, 1200, 1500]);
    });

    it('begin anew when the loop comes round: the round before is a take by then', () => {
        takenDown(['bass'], 60, 3800);
        takenDown(['bass'], 62, 10);
        expect(drawn()).toEqual([['bass', 62, 10, undefined]]);
    });
});
