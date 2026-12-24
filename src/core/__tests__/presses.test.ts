import { afterEach, expect, it } from 'vitest';
import type { Arrangement } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { press, pressName } from '../presses';

afterEach(() => useArrangementStore.getState().setArrangement(null));

it('mutes and solos a track by its id, and leaves the others', () => {
    const song = () => useArrangementStore.getState();
    song().setArrangement({
        title: 'Live', tempoBpm: 120, timeSignature: [4, 4], ppq: 960, graph: { nodes: [], edges: [] },
        tracks: ['Drums', 'Bass'].map((name) => ({ id: name.toLowerCase(), ref: name.toLowerCase(), name, kind: 'midi', clips: [] })),
    } as unknown as Arrangement);
    const hit = (word: string) => { press(word, new Map()); return song().arrangement!.tracks.map(({ mute, solo }) => `${mute ? 'm' : ''}${solo ? 's' : ''}`); };
    expect(hit('mute.drums')).toEqual(['m', '']);
    expect(hit('mute.drums')).toEqual(['', '']);
    expect(hit('solo.bass')).toEqual(['', 's']);
    // One that is gone presses nothing.
    expect(hit('mute.piano')).toEqual(['', 's']);
    expect(['mute.drums', 'solo.bass'].map(pressName)).toEqual(['Mute Drums', 'Solo Bass']);
});
