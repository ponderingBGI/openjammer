import { afterEach, beforeEach, expect, it, onTestFinished } from 'vitest';
import { useSetList } from '../../core/setList';
import { nextLine } from '../../core/songGrid';
import { setSongTransportDriver, useArrangementStore } from '../../store/arrangementStore';
import { goBySections, goTo, goToSection, goWhilePlaying, sectionNamed, stayHere, stayIn, staying } from '../goTo';
import { timebase } from '../time';
import type { Arrangement } from '../types';

const BAR = 3840;
const asked: (readonly [number | null, number])[] = [];
const song = () => useArrangementStore.getState();
const loop = () => song().arrangement!.locations!.find(({ kind }) => kind === 'loop');

beforeEach(() => {
    asked.length = 0;
    setSongTransportDriver({ play() {}, pause() {}, seek() {}, loop() {}, lacks: () => '', goOn: (_, to, at) => asked.push([to, at]) });
    song().setArrangement({
        title: 'Live', tempoBpm: 120, timeSignature: [4, 4], ppq: 960, tracks: [], graph: { nodes: [], edges: [] },
        locations: [
            { id: 'verse', name: 'Verse', kind: 'section', startTick: 0 },
            { id: 'chorus', name: 'Chorus', kind: 'section', startTick: 12 * BAR },
            { id: 'end', name: 'End', kind: 'section', startTick: 20 * BAR, endTick: 24 * BAR },
        ],
    } as unknown as Arrangement);
});
afterEach(() => setSongTransportDriver(null));

/** A song counted in beats, that many in a bar. */
const inBeats = (beats: number) => timebase({ ppq: 1, tempoBpm: 120, timeSignature: [beats, 4] });

const plays = (tick: number) => useArrangementStore.setState({ isPlaying: true, playheadTick: tick, transportFrameAtMs: null });

it('waits for the end of the part, or for a phrase counted from where the part begins', () => {
    const parts = [{ from: 0, to: 48 }, { from: 48, to: 80 }, { from: 80, to: 200 }];
    expect([1, 31.9, 33, 49, 80.5, 113].map((at) => nextLine(at, inBeats(4), parts))).toEqual([32, 32, 48, 80, 112, 144]);
    expect(nextLine(33, inBeats(4), parts, true)).toBe(36);
    // On a line it is the next one that is waited for, and a song without parts has its phrases from the start.
    expect([nextLine(32, inBeats(4), []), nextLine(5, inBeats(3), [])]).toEqual([64, 24]);
});

it('goes to a part in time while the song plays, and at once while it stands', () => {
    expect(goTo('chorus')).toBe(12 * BAR);
    expect([song().playOriginTick, asked]).toEqual([12 * BAR, []]);
    plays(3 * BAR + 100);
    goTo('chorus');
    goTo('chorus', true);
    plays(9 * BAR);
    goTo('end');
    expect(asked).toEqual([[12 * BAR, 8 * BAR], [12 * BAR, 4 * BAR], [20 * BAR, 12 * BAR]]);
    expect(goTo('gone')).toBeNull();
});

it('stays when the part that comes next is pressed again', () => {
    plays(BAR);
    goToSection('chorus');
    useArrangementStore.setState({ comesNext: { toTick: 12 * BAR, atTick: 8 * BAR } });
    goToSection('end');
    goToSection('chorus');
    expect(asked).toEqual([[12 * BAR, 8 * BAR], [20 * BAR, 8 * BAR], [null, 0]]);
});

it('goes to the part before or behind this one', () => {
    goBySections(1);
    expect(song().playOriginTick).toBe(12 * BAR);
    goBySections(-1);
    expect(song().playOriginTick).toBe(0);
    // There is none before the first.
    goBySections(-1);
    expect(song().playOriginTick).toBe(0);
    plays(13 * BAR);
    goBySections(1);
    expect(asked).toEqual([[20 * BAR, 20 * BAR]]);
});

it('goes round a part that is asked for: at once while it stands, and once it is there while it plays', () => {
    stayIn('chorus');
    expect([song().playOriginTick, loop()?.startTick, loop()?.endTick, song().loopEnabled]).toEqual([12 * BAR, 12 * BAR, 20 * BAR, true]);
    song().setLoopEnabled(false);
    plays(BAR);
    stayIn('end');
    expect([asked, song().loopEnabled]).toEqual([[[20 * BAR, 8 * BAR]], false]);
    useArrangementStore.setState({ comesNext: { toTick: 20 * BAR, atTick: 8 * BAR } });
    useArrangementStore.setState({ playheadTick: 20 * BAR + 10, comesNext: null });
    expect([loop()?.startTick, loop()?.endTick, staying()]).toEqual([20 * BAR, 24 * BAR, true]);
});

it('goes round the part it is in, and takes the loop along to the next', () => {
    plays(BAR);
    stayHere();
    expect([loop()?.startTick, loop()?.endTick, song().loopEnabled, staying()]).toEqual([0, 12 * BAR, true, true]);
    goToSection('chorus');
    useArrangementStore.setState({ comesNext: { toTick: 12 * BAR, atTick: 8 * BAR } });
    // Between two words of the engine the playhead is there already.
    expect(loop()?.startTick).toBe(0);
    useArrangementStore.setState({ playheadTick: 12 * BAR + 10, comesNext: null });
    expect([loop()?.startTick, loop()?.endTick, staying()]).toEqual([12 * BAR, 20 * BAR, true]);
    stayHere();
    expect(song().loopEnabled).toBe(false);
});

it('knows a part by its name, and of several takes the next', () => {
    const more = [{ id: 'c2', name: 'Chorus 2', startTick: 24 * BAR }, { id: 'c3', name: 'Last Chorus', startTick: 32 * BAR }];
    song().apply(more.map((one, index) => ({ kind: 'addLocation', index: 3 + index, location: { ...one, kind: 'section' } })));
    expect([sectionNamed('chorus'), sectionNamed('last chorus'), sectionNamed('bridge')]).toEqual(['chorus', 'c3', undefined]);
    song().apply({ kind: 'setLocationName', locationId: 'chorus', name: 'Chorus 1' });
    plays(25 * BAR);
    expect(sectionNamed('chorus')).toBe('c3');
    plays(33 * BAR);
    expect(sectionNamed('chorus')).toBe('chorus');
});

it('leaves the loop where it is when a jump is called off', () => {
    plays(BAR);
    stayHere();
    goToSection('chorus');
    useArrangementStore.setState({ comesNext: { toTick: 12 * BAR, atTick: 8 * BAR } });
    stayHere();
    expect(asked.at(-1)).toEqual([null, 0]);
    useArrangementStore.setState({ comesNext: null });
    expect([loop()?.startTick, song().loopEnabled]).toEqual([0, true]);
});

it('a press on a name leaves a take alone', () => {
    plays(3 * BAR);
    onTestFinished(() => useArrangementStore.setState({ isRecording: false }));
    useArrangementStore.setState({ isRecording: true });
    goWhilePlaying('chorus');
    expect(asked).toEqual([]);
    useArrangementStore.setState({ isRecording: false });
    goWhilePlaying('chorus');
    expect(asked).toEqual([[12 * BAR, 8 * BAR]]);
});

it('calls off the next song that waits', () => {
    const next = { id: '/next.oj', name: 'Next' };
    useSetList.setState({ songs: [next], pressed: next });
    onTestFinished(() => useSetList.setState({ songs: [], pressed: null }));
    plays(3 * BAR);
    goTo('chorus');
    expect([useSetList.getState().pressed, asked]).toEqual([null, [[12 * BAR, 8 * BAR]]]);
});
