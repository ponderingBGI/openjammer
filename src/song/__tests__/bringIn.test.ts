import { afterEach, beforeEach, expect, it } from 'vitest';
import { setSongTransportDriver, useArrangementStore } from '../../store/arrangementStore';
import { bringIn, bringInOrOut } from '../bringIn';
import type { Arrangement } from '../types';
import type { Verb } from '../verbs';

const BAR = 3840;
const asked: [number, readonly Verb[] | null][] = [];
const song = () => useArrangementStore.getState();
const muted = () => song().arrangement!.tracks.filter(({ mute }) => mute).map(({ id }) => id);
const track = (id: string, mute?: true) => ({ id, ref: id, name: id, clips: [], ...(mute && { mute }) });

beforeEach(() => {
    asked.length = 0;
    setSongTransportDriver({ play() {}, pause() {}, seek() {}, loop() {}, lacks: () => '', later: async (_, atTick, verbs) => { asked.push([atTick, verbs]); return []; } });
    song().setArrangement({
        title: 'Live', tempoBpm: 120, timeSignature: [4, 4], ppq: 960, graph: { nodes: [], edges: [] },
        tracks: [track('beat', true), track('low', true), track('lead')],
    } as unknown as Arrangement);
});
afterEach(() => setSongTransportDriver(null));

const plays = (tick: number) => useArrangementStore.setState({ isPlaying: true, playheadTick: tick, transportFrameAtMs: null });

it('comes in on the next bar line while the song plays, together with what waits', () => {
    plays(2 * BAR + 100);
    expect(bringIn(['beat'], true).atTick).toBe(3 * BAR);
    expect(bringIn(['lead', 'gone'], false).atTick).toBe(3 * BAR);
    expect(asked).toEqual([
        [3 * BAR, [{ kind: 'setTrackMute', trackId: 'beat', mute: false }]],
        [3 * BAR, [{ kind: 'setTrackMute', trackId: 'lead', mute: true }]],
    ]);
    expect(song().comesIn).toEqual([{ atTick: 3 * BAR, tracks: { beat: true, lead: false } }]);
    // It is the engine that writes it into the song, on that line.
    expect(muted()).toEqual(['beat', 'low']);
});

it('comes at once while the song stands, as one step', () => {
    expect(bringIn(['beat', 'low', 'lead'], true).atTick).toBeNull();
    expect([muted(), asked]).toEqual([[], []]);
    song().undo();
    expect(muted()).toEqual(['beat', 'low']);
});

it('calls off what waits where it waits, also once another bar is next', () => {
    plays(100);
    bringInOrOut('beat');
    plays(BAR + 100);
    bringInOrOut('beat');
    expect(asked.map(([atTick]) => atTick)).toEqual([BAR, BAR]);
    expect(song().comesIn).toEqual([]);
});

it('stays as it is when it is pressed again before the line', () => {
    plays(100);
    bringInOrOut('beat');
    bringInOrOut('low');
    bringInOrOut('beat');
    expect(song().comesIn).toEqual([{ atTick: BAR, tracks: { low: true } }]);
    bringInOrOut('low');
    expect(song().comesIn).toEqual([]);
});
