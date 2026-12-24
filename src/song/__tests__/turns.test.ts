import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { evaluateAutomation, placeOnDial, setTrackParamSource, trackOutputParams, type AddressableParam } from '../automation';
import { normalizeArrangement } from '../normalize';
import { dialTurned, dropMove, fewer, followHands, keepMove, letGo, movedBySong, turnInSong, useMove, valueInSong } from '../turns';
import type { AutomationLane, AutomationPoint } from '../types';

const CUTOFF = 'f.cutoff';
const dial = (ref: string, min: number, max: number): AddressableParam => ({ ref, id: 0, name: ref.split('.')[1]!, min, max, default: min, label: { group: 'Filter', name: ref } });
const PARAMS = [dial(CUTOFF, 20, 20_000), dial('f.q', 0, 1), { ...dial('f.wired', 0, 1), status: 'Wired: the wire wins' }];

/** 960 ticks a beat at 125 bpm: two ticks a millisecond. */
const PER_MS = 2;
const LINE: AutomationPoint[] = [{ tick: 0, value: 0.2 }, { tick: 8000, value: 1 }];

let tick = 0;
let unfollow = () => {};
const store = () => useArrangementStore.getState();
const lanes = () => store().arrangement!.tracks[0]!.automation ?? [];
const line = (id = 'q') => lanes().find((lane) => lane.id === id)!;
const at = (when: number, id = 'q') => evaluateAutomation(line(id).points, when, line(id).interp)!;
const undos = () => useHistoryStore.getState().cursor;
/** The song goes on for so long. */
const passes = (ms: number) => {
    for (let left = ms; left > 0; left -= 10) {
        tick += 10 * PER_MS;
        vi.advanceTimersByTime(10);
    }
};
const hand = (kind: 'pointerdown' | 'pointerup') => {
    window.dispatchEvent(new Event(kind));
    if (kind === 'pointerup') vi.advanceTimersByTime(0);
};

function song(automation: AutomationLane[] = [{ id: 'q', ref: 'f.q', param: 0, interp: 'Linear', points: LINE }]): void {
    store().setArrangement(normalizeArrangement({
        name: 'Turns', tempoBpm: 125, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
        tracks: [{ id: 'lead', name: 'Lead', ref: 'lead', clips: [], automation }],
    }));
    useHistoryStore.getState().clear();
    useArrangementStore.setState({ isPlaying: true, currentTick: () => tick });
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    setTrackParamSource((_song, track) => [...trackOutputParams(track), ...PARAMS]);
    song();
    tick = 2000;
    useUiViewStore.setState({ dockOpen: true, surface: 'arrangement' });
    unfollow = followHands();
});
afterEach(() => {
    unfollow();
    dropMove();
    setTrackParamSource(null);
    useArrangementStore.setState({ isPlaying: false });
    vi.useRealTimers();
});

describe('a dial the song moves', () => {
    it('is where the line is, and only while that is heard', () => {
        expect(valueInSong('f.q')).toBeCloseTo(0.4);
        tick = 4000;
        expect(valueInSong('f.q')).toBeCloseTo(0.6);
        expect(valueInSong(CUTOFF)).toBeUndefined();
        song([{ id: 'q', ref: 'f.q', param: 0, state: 'Off', points: LINE }]);
        expect(movedBySong('f.q')).toBeUndefined();
        song([{ id: 'w', ref: 'f.wired', param: 0, points: LINE }]);
        expect(movedBySong('f.wired')).toBeUndefined();
        song([{ id: 'q', ref: 'f.q', param: 0, points: [] }]);
        expect(movedBySong('f.q')).toBeUndefined();
    });

    it('goes with the hand while the song plays, and back to the line where it lets go', () => {
        hand('pointerdown');
        expect(turnInSong('f.q', 0.9)).toBe(true);
        expect(valueInSong('f.q')).toBe(0.9);
        // Heard for as long as it is held, also when the hand rests: the line is written ahead of the playhead.
        passes(700);
        expect(at(tick)).toBeCloseTo(0.9);
        expect(at(tick + 400)).toBeCloseTo(0.9);
        turnInSong('f.q', 0.1);
        passes(300);
        const end = tick;
        hand('pointerup');
        // Before it and after it the line is as it was.
        expect(at(1990)).toBeCloseTo(0.399);
        expect(at(2010)).toBeCloseTo(0.9);
        expect(at(end - 100)).toBeCloseTo(0.1);
        expect(at(end + 500)).toBeCloseTo(0.2 + 0.8 * ((end + 500) / 8000));
        expect(at(8000)).toBe(1);
        expect(undos()).toBe(1);
        useHistoryStore.getState().undo();
        expect(line().points).toEqual(LINE);
    });

    it('stays as the hand left it where the line has nothing more to say', () => {
        tick = 9000;
        hand('pointerdown');
        turnInSong('f.q', 0.3);
        passes(400);
        hand('pointerup');
        expect(at(20_000)).toBeCloseTo(0.3);
        expect(at(8000)).toBe(1);
    });

    it('lies over what the round before it wrote, when a loop comes round', () => {
        store().apply({ kind: 'addLocation', index: 0, location: { id: 'loop', kind: 'loop', name: 'Loop', startTick: 2000, endTick: 4000 } });
        useArrangementStore.setState({ loopOn: true });
        useHistoryStore.getState().clear();
        tick = 3600;
        hand('pointerdown');
        turnInSong('f.q', 0.9);
        passes(200);
        tick = 2000;
        turnInSong('f.q', 0.5);
        passes(100);
        hand('pointerup');
        expect(at(2100)).toBeCloseTo(0.5);
        // What neither round came by is the old line.
        expect(at(3000)).toBeCloseTo(0.5, 5);
        expect(at(2900)).toBeCloseTo(0.49);
        expect(at(3700)).toBeCloseTo(0.9);
        expect(at(3990)).toBeCloseTo(0.9);
        expect(undos()).toBe(1);
    });

    it('moves the whole line while the song stands still, as far as the dial went', () => {
        song([{ id: 'cut', ref: CUTOFF, param: 0, interp: 'Linear', points: [{ tick: 0, value: 200 }, { tick: 4000, value: 2000 }] }]);
        useArrangementStore.setState({ isPlaying: false });
        tick = 0;
        hand('pointerdown');
        turnInSong(CUTOFF, 300);
        turnInSong(CUTOFF, 400);
        hand('pointerup');
        // Twice as high, everywhere: a frequency is heard by its ratios.
        expect(line('cut').points.map(({ value }) => Math.round(value))).toEqual([400, 4000]);
        expect(undos()).toBe(1);
    });

    it('keeps steps as steps', () => {
        song([{ id: 'q', ref: 'f.q', param: 0, points: [{ tick: 0, value: 0 }, { tick: 6000, value: 1 }] }]);
        hand('pointerdown');
        turnInSong('f.q', 0.5);
        passes(100);
        hand('pointerup');
        expect(at(2100)).toBe(0.5);
        expect(at(2400)).toBe(0);
        expect(at(6000)).toBe(1);
    });

    it('a wheel lets go by itself', () => {
        turnInSong('f.q', 0.5);
        expect(store().isGestureOpen()).toBe(true);
        passes(700);
        expect(store().isGestureOpen()).toBe(false);
        expect(undos()).toBe(1);
    });
});

describe('a dial the song does not move', () => {
    /** As a card does it: one gesture for the turn. */
    const turn = (values: Record<string, number>, before = { cutoff: 1000 }) => dialTurned('f', values, before);
    const held = (what: () => void) => {
        hand('pointerdown');
        what();
        hand('pointerup');
    };

    it('is only turned: the song has nothing of it until it is taken', () => {
        held(() => {
            for (let i = 1; i <= 50; i++) {
                turn({ cutoff: 1000 + i * 100 });
                passes(10);
            }
        });
        const { move } = useMove.getState();
        expect(move).toMatchObject({ node: 'f', trackId: 'lead', held: false, span: [2000, 3000] });
        expect(lanes()).toHaveLength(1);
        const [id] = keepMove();
        expect(useMove.getState().move).toBeNull();
        expect(line(id)).toMatchObject({ ref: CUTOFF, interp: 'Linear' });
        expect(at(1999, id)).toBe(1000);
        expect(at(2500, id)).toBeCloseTo(3500, -3);
        expect(at(9000, id)).toBe(6000);
        expect(undos()).toBe(1);
        useHistoryStore.getState().undo();
        expect(lanes()).toHaveLength(1);
    });

    it('that is only set is no movement, and neither is one turned while the song stands or the timeline is away', () => {
        held(() => turn({ cutoff: 4000 }));
        passes(2000);
        expect(useMove.getState().move).toBeNull();
        // The assistant's hand is no hand.
        for (let i = 1; i <= 50; i++) { turn({ cutoff: 1000 + i * 10 }); passes(10); }
        expect(useMove.getState().move).toBeNull();
        const swept = () => held(() => { for (let i = 1; i <= 50; i++) { turn({ cutoff: 1000 + i * 10 }); passes(10); } });
        useArrangementStore.setState({ isPlaying: false });
        swept();
        expect(useMove.getState().move).toBeNull();
        useArrangementStore.setState({ isPlaying: true });
        useUiViewStore.setState({ dockOpen: false, surface: 'canvas' });
        swept();
        expect(useMove.getState().move).toBeNull();
    });

    it('goes away when nobody takes it', () => {
        held(() => { for (let i = 1; i <= 50; i++) { turn({ cutoff: 1000 + i * 10 }); passes(10); } });
        expect(useMove.getState().move).not.toBeNull();
        passes(10_000);
        expect(useMove.getState().move).toBeNull();
        expect(keepMove()).toEqual([]);
    });
});

describe('fewer', () => {
    it('draws a sweep with few points, and none of them far from the hand', () => {
        const param = PARAMS[0]!;
        const sweep = Array.from({ length: 400 }, (_, i) => ({ tick: i * 20, value: 1000 * 2 ** Math.sin(i / 40) }));
        const drawn = fewer(sweep, param);
        expect(drawn.length).toBeLessThan(60);
        for (const { tick: when, value } of sweep) expect(Math.abs(placeOnDial(param, evaluateAutomation(drawn, when, 'Linear')!) - placeOnDial(param, value))).toBeLessThan(0.006);
    });
});

it('lets go once, however often it is told', () => {
    letGo();
    letGo();
    expect(undos()).toBe(0);
});
