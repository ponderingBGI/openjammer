import { afterEach, describe, expect, it } from 'vitest';
import { emptySong } from '../../song/emptySong';
import { COUNTING_IN } from '../../song/transportFrame';
import { useArrangementStore } from '../../store/arrangementStore';
import { inkPlace, noteOf } from '../coreInk';
import { nodesHearingInput } from '../deviceEdits';
import { docFromLines } from '../protocol';

describe('a note request, read for the ink', () => {
    it('reads its own words', () => {
        expect(noteOf(['on', '60', '0.5'])).toMatchObject({ what: 'on', key: 60, velocity: 0.5 });
        expect(noteOf(['off', '60'])).toMatchObject({ what: 'off', key: 60 });
        expect(noteOf(['off', 'all'])).toMatchObject({ what: 'all' });
    });

    it('reads the bytes of a MIDI message', () => {
        expect(noteOf(['midi', '90', '3c', '7f'])).toEqual({ what: 'on', key: 60, velocity: 1, channel: 1 });
        // A note on with no velocity is a note off.
        expect(noteOf(['midi', '91', '3c', '00'])).toEqual({ what: 'off', key: 60, channel: 2 });
        expect(noteOf(['midi', '80', '3c', '40'])).toEqual({ what: 'off', key: 60, channel: 1 });
        expect(noteOf(['midi', 'b0', '40', '7f'])).toEqual({ what: 'cc', controller: 64, amount: 1, channel: 1 });
        expect(noteOf(['midi', 'e0', '00', '40'])).toEqual({ what: 'bend', amount: 0, channel: 1 });
        expect(noteOf(['midi', 'e0', '7f', '7f'])).toEqual({ what: 'bend', amount: 1, channel: 1 });
        expect(noteOf(['midi', 'c0', '05'])).toBeNull();
    });
});

describe('the keyboards that hear an input of the computer', () => {
    const inputs = [{ n: 1, name: 'MiniLab 3 MIDI' }, { n: 2, name: 'Launchkey' }];
    const patch = docFromLines(['node low midi.in name="minilab"', 'node high midi.in device=2', 'node all midi.in', 'node ten midi.in channel=10', 'node keys keys.in']);

    it('are those with its name or its number, and those that hear every one', () => {
        expect(nodesHearingInput(patch, inputs, 1)).toEqual(['low', 'all']);
        expect(nodesHearingInput(patch, inputs, 2)).toEqual(['high', 'all']);
    });

    it('are on its channel, when they hear only one', () => {
        expect(nodesHearingInput(patch, inputs, 2, 10)).toEqual(['high', 'all', 'ten']);
    });
});

describe('where a note is while the song counts in', () => {
    afterEach(() => useArrangementStore.getState().setArrangement(null));
    const BAR = 3840;
    const counting = (playheadTick: number) => {
        useArrangementStore.getState().setArrangement(emptySong());
        useArrangementStore.setState({ isPlaying: true, transportPending: null, transportMotion: COUNTING_IN, countInBars: 1, playheadTick });
    };

    it('is as long before the first beat as there is left to count', () => {
        counting(2 * BAR);
        // A bar is two seconds.
        expect(inkPlace(1000, 0)).toEqual({ rolling: true, tick: 2 * BAR - BAR / 2, ticksPerMs: 1.92 });
        expect(inkPlace(2000, 0).tick).toBe(2 * BAR);
    });

    it('is no part of the song before the song, but for the first beat struck early', () => {
        counting(0);
        expect(inkPlace(500, 0)).toMatchObject({ rolling: false, tick: 0 });
        expect(inkPlace(1950, 0)).toMatchObject({ rolling: true });
    });
});
