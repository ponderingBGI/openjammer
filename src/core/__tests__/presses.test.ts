import { afterEach, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../engine/types';
import type { Arrangement } from '../../song/types';
import { setSongTransportDriver, useArrangementStore } from '../../store/arrangementStore';
import { boundTo, readDoes, writeDoes } from '../../midi/does';
import { useGraphStore } from '../../store/graphStore';
import * as names from '../names';
import { arrangementId, setSongNames, songId } from '../coreSongNotes';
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

it('has a track come in on the next bar line, or at once while the song stands', () => {
    const song = () => useArrangementStore.getState();
    const asked: number[] = [];
    setSongTransportDriver({ play() {}, pause() {}, seek() {}, loop() {}, lacks: () => '', later: async (_, atTick) => { asked.push(atTick); return []; } });
    song().setArrangement({
        title: 'Live', tempoBpm: 120, timeSignature: [4, 4], ppq: 960, graph: { nodes: [], edges: [] },
        tracks: [{ id: 'drums', ref: 'drums', name: 'Drums', kind: 'midi', clips: [], mute: true }],
    } as unknown as Arrangement);
    expect(pressName('bring.drums')).toBe('Bring in Drums');
    press('bring.drums', new Map());
    expect([song().arrangement!.tracks[0]!.mute ?? false, asked]).toEqual([false, []]);
    useArrangementStore.setState({ isPlaying: true, playheadTick: 100, transportFrameAtMs: null });
    press('bring.drums', new Map());
    expect([song().arrangement!.tracks[0]!.mute ?? false, asked]).toEqual([false, [3840]]);
    expect(song().comesIn).toEqual([{ atTick: 3840, tracks: { drums: false } }]);
    useArrangementStore.setState({ isPlaying: false });
    setSongTransportDriver(null);
});

it('finds a track by the name of its node, whatever that holds, once it was kept in a device', () => {
    const song = () => useArrangementStore.getState();
    const ids = ['synth_bass', 'lead_dark', 'band.bass', 'Größe 2'];
    song().setArrangement({
        title: 'Live', tempoBpm: 120, timeSignature: [4, 4], ppq: 960, graph: { nodes: [], edges: [] },
        tracks: ids.map((id) => ({ id, ref: id, name: `Track ${id}`, kind: 'midi', clips: [] })),
    } as unknown as Arrangement);
    // As the engine's song names them by hand, and as this page does.
    for (const names of [new Map(), new Map([[arrangementId('synth_bass'), 'synth_bass']])]) {
        setSongNames(names);
        for (const id of ids) {
            const word = `mute.${songId(id)}`;
            const [kept] = readDoes(writeDoes(boundTo(new Map(), word, 'n38@10'))).keys();
            expect(kept).toBe(word);
            expect(pressName(kept!)).toBe(`Mute Track ${id}`);
            press(kept!, new Map());
            expect(song().arrangement!.tracks.find((track) => track.id === id)!.mute).toBe(true);
            press(kept!, new Map());
        }
    }
    setSongNames(new Map());
});

it('goes from one sound of an instrument to the next, and back', () => {
    const played = vi.spyOn(names, 'playInstrument').mockResolvedValue();
    const id = 'band/low_end';
    useGraphStore.setState({ nodes: new Map([[id, { id, type: 'core', data: { coreKind: 'instrument.bass' }, ports: [], parentId: null, position: { x: 0, y: 0 } } as unknown as GraphNode]]) });
    const [next, before] = [...readDoes(`sound.${songId(id)}=n36@10 before.${songId(id)}=n37@10`).keys()];
    press(next!, new Map());
    press(before!, new Map());
    press('sound.gone', new Map());
    expect(played.mock.calls.map(([on, { name }]) => [on, name])).toEqual([[id, 'Double bass'], [id, 'Electric guitar']]);
    expect(pressName(next!)).toBe('Next sound');
    played.mockRestore();
    useGraphStore.setState({ nodes: new Map() });
});
