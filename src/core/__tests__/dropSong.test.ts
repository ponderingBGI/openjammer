import { beforeEach, describe, expect, it } from 'vitest';
import { emptySong } from '../../song/emptySong';
import { midiBytes, track } from '../../song/__tests__/midiBytes';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { dropInSong } from '../dropSong';

const NOTE = track([0, 0x90, 60, 100], [96, 0x80, 60, 0]);
const file = (name: string, ...parts: number[][]) => new File([midiBytes(parts) as BlobPart], name);
const clips = () => useArrangementStore.getState().arrangement!.tracks.map((one) => one.clips.map(({ startTick }) => startTick));

describe('a MIDI file let go on the canvas', () => {
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(emptySong('Synth', 'synth', ['pad']));
        useUiViewStore.getState().setDockOpen(false);
    });

    it('goes in from the bar the playhead is in, and the timeline comes up with it chosen', async () => {
        useArrangementStore.getState().seek(3840 + 700);
        expect(await dropInSong([file('riff.mid', NOTE)])).toEqual([]);
        expect(clips()).toEqual([[], [3840]]);
        expect(useUiViewStore.getState().dockOpen).toBe(true);
        expect(useEditingContextStore.getState().viewports.arrangement?.selection.clipIds).toHaveLength(1);
    });

    it('is played by the instrument it is let go on, also one under the same keys, when it has one part', async () => {
        await dropInSong([file('riff.mid', NOTE)], 'pad');
        expect(clips()).toEqual([[0]]);
        await dropInSong([file('duo.mid', NOTE, NOTE)], 'synth');
        expect(clips()).toEqual([[0], [0], [0]]);
    });

    it('says which file could not be read, and brings the timeline up for none', async () => {
        const broken = new File(['no'], 'broken.mid');
        expect(await dropInSong([broken])).toEqual([{ file: broken, why: expect.stringContaining('could not go into the song') }]);
        expect(useUiViewStore.getState().dockOpen).toBe(false);
    });
});
