import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSongValue } from '../../components/Nodes/useSongValue';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { evaluateAutomation, placeOnDial, setTrackParamSource, trackOutputParams, type AddressableParam } from '../automation';
import { normalizeArrangement } from '../normalize';
import { dialTurned, dropMove, fewer, followHands, keepMove, knobTurned, letGo, lookAtMove, movedBySong, turnInSong, useMove, valueInSong } from '../turns';
import type { AutomationLane, AutomationPoint } from '../types';

const CUTOFF = 'f.cutoff';
const dial = (ref: string, min: number, max: number): AddressableParam => ({ ref, id: 0, name: ref.split('.')[1]!, min, max, default: min, label: { group: 'Filter', name: ref } });
const PARAMS = [dial(CUTOFF, 20, 20_000), dial('f.q', 0, 1), dial('f.q2', 0, 1), { ...dial('f.mode', 0, 5), choices: ['a', 'b', 'c', 'd', 'e', 'f'] }, { ...dial('f.wired', 0, 1), status: 'Wired: the wire wins' }];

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

    describe('a choice', () => {
        const LOOKS: AutomationLane = { id: 'm', ref: 'f.mode', param: 0, points: [{ tick: 0, value: 1 }, { tick: 3840, value: 4 }, { tick: 4100, value: 4 }, { tick: 7680, value: 2 }] };
        const choose = (value: number) => {
            hand('pointerdown');
            turnInSong('f.mode', value);
            passes(60);
            hand('pointerup');
        };

        it('stays until the line chooses again, from the beat it was meant for', () => {
            song([LOOKS]);
            tick = 3840 + 960 + 150;
            choose(3);
            expect([100, 4799, 4801, 7600, 7681].map((when) => at(when, 'm'))).toEqual([1, 4, 3, 3, 2]);
            expect(undos()).toBe(1);
        });

        it('is made for where the song stands, and leaves the others alone', () => {
            song([LOOKS]);
            useArrangementStore.setState({ isPlaying: false });
            tick = 3840;
            choose(0);
            expect([100, 3900, 7000, 7681].map((when) => at(when, 'm'))).toEqual([1, 0, 0, 2]);
        });

        it('is a move with one press', () => {
            song([]);
            tick = 1000;
            hand('pointerdown');
            dialTurned('f', { mode: 4 }, { mode: 1 });
            hand('pointerup');
            const [id] = keepMove();
            tick = 0;
            expect([900, 961, 5000].map((when) => at(when, id))).toEqual([1, 4, 4]);
        });
    });

    it('a wheel lets go by itself', () => {
        turnInSong('f.q', 0.5);
        expect(store().isGestureOpen()).toBe(true);
        passes(700);
        expect(store().isGestureOpen()).toBe(false);
        expect(undos()).toBe(1);
    });

    it('shows the hand to the last digit, so that small steps add up', () => {
        song([{ id: 'c', ref: CUTOFF, param: 0, interp: 'Linear', points: [{ tick: 0, value: 1000 }, { tick: 8000, value: 2000 }] }]);
        const shown = renderHook(() => useSongValue(CUTOFF));
        for (const to of [1250.5, 1250.6, 1250.7]) {
            act(() => { turnInSong(CUTOFF, to); });
            expect(shown.result.current).toBe(to);
        }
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
        expect(move).toMatchObject({ node: 'f', dials: [{ ref: CUTOFF, trackId: 'lead' }], held: false, span: [2000, 3000] });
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

    it('is a move when the press took the focus from something else, and is let go when the window loses it', () => {
        const clip = document.body.appendChild(document.createElement('button'));
        const sweep = () => {
            for (const cutoff of [2000, 3000, 4000, 5000]) {
                turn({ cutoff });
                passes(100);
            }
        };
        clip.focus();
        held(() => {
            clip.blur();
            sweep();
        });
        expect(useMove.getState().move?.dials[0]?.ref).toBe(CUTOFF);
        clip.remove();
        dropMove();
        held(() => {
            window.dispatchEvent(new Event('blur'));
            passes(1000);
            sweep();
        });
        expect(useMove.getState().move).toBeNull();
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

    it('is kept when its track is only just being made, right after Play', () => {
        const known = [...PARAMS];
        setTrackParamSource((_song, track) => [...trackOutputParams(track)]);
        hand('pointerdown');
        for (const q of [200, 900, 4000]) {
            dialTurned('f', { cutoff: q }, { cutoff: 20 });
            passes(150);
        }
        expect(useMove.getState().move).toBeNull();
        setTrackParamSource((_song, track) => [...trackOutputParams(track), ...known]);
        hand('pointerup');
        expect(useMove.getState().move).toMatchObject({ node: 'f', dials: [{ ref: CUTOFF, trackId: 'lead', before: 20 }] });
    });

    it('goes away when nobody takes it', () => {
        held(() => { for (let i = 1; i <= 50; i++) { turn({ cutoff: 1000 + i * 10 }); passes(10); } });
        expect(useMove.getState().move).not.toBeNull();
        passes(10_000);
        expect(useMove.getState().move).toBeNull();
        expect(keepMove()).toEqual([]);
    });
});

describe('a knob of a device', () => {
    let box = 0;
    beforeEach(() => { box++; });
    /** A hand turns control `knob` of a device from 0 to `to` in half a second, with a message every 10 ms. */
    const sweep = (knob: string, refs: string[], to = 1, each = (_value: number) => {}) => {
        for (let i = 1; i <= 50; i++) {
            const value = (to * i) / 50;
            knobTurned(`${box}.${knob}`, refs, value, (to * (i - 1)) / 50);
            each(value);
            passes(10);
        }
    };

    it('plays over the line it has a cable to, and the line goes on when it rests', () => {
        sweep('k1', ['f.q'], 0.5, (value) => expect(valueInSong('f.q')).toBe(value));
        expect(useMove.getState().move).toBeNull();
        passes(1000);
        expect(at(2500)).toBeCloseTo(0.25, 1);
        // It was let go 0.6 s after its last message, and the line took 0.2 s to come back.
        expect(at(4100)).toBeCloseTo(0.5);
        expect(at(4700)).toBeCloseTo(0.67);
        expect(valueInSong('f.q')).toBeCloseTo(0.7);
        expect(undos()).toBe(1);
    });

    it('changes nothing in the song while that stands still or its timeline is closed: it is where a hand left it, not where the song is', () => {
        for (const state of ['still', 'closed']) {
            useArrangementStore.setState({ isPlaying: state === 'closed' });
            useUiViewStore.setState(state === 'closed' ? { dockOpen: false, surface: 'canvas' } : {});
            const there = tick;
            knobTurned(`${box}.${state}`, ['f.q'], 0.9, 0);
            expect(valueInSong('f.q')).toBe(0.9);
            passes(610);
            if (state === 'still') tick = there;
            expect(valueInSong('f.q')).toBeCloseTo(evaluateAutomation(LINE, tick, 'Linear')!);
        }
        expect(line().points).toEqual(LINE);
        expect(undos()).toBe(0);
    });

    it('turned for the first time is a move, and two hands on two cards make one', () => {
        sweep('k1', [CUTOFF], 5000, (value) => knobTurned(`${box}.k2`, ['f.q2'], value / 5000, 0));
        expect(useMove.getState().move).toMatchObject({ node: 'f', held: true });
        passes(700);
        expect(useMove.getState().move).toMatchObject({ held: false });
        expect(useMove.getState().move!.dials.map(({ ref }) => ref).sort()).toEqual([CUTOFF, 'f.q2']);
        const kept = keepMove();
        expect(kept).toHaveLength(2);
        expect(lanes().map(({ ref }) => ref).sort()).toEqual([CUTOFF, 'f.q', 'f.q2']);
        expect(undos()).toBe(1);
    });

    it('is done when the song stops, at a press and at a shortcut, so an undo right after it is heard', () => {
        const ways = [
            () => useArrangementStore.setState({ isPlaying: false }),
            () => { hand('pointerdown'); hand('pointerup'); },
            () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })); },
        ];
        for (const [i, way] of ways.entries()) {
            song();
            sweep(`way${i}`, ['f.q'], 0.5);
            expect(undos()).toBe(0);
            way();
            expect(undos()).toBe(1);
            useHistoryStore.getState().undo();
            expect(line().points).toEqual(LINE);
        }
    });

    it('that turns on over the end of a loop is there at the beginning of the round after it', () => {
        store().apply({ kind: 'addLocation', index: 0, location: { id: 'loop', kind: 'loop', name: 'Loop', startTick: 2000, endTick: 4000 } });
        useArrangementStore.setState({ loopOn: true });
        // Down for a round, and the next message comes 30 ms into the one after it.
        for (let i = 1; i <= 98; i++) {
            knobTurned(`${box}.k1`, ['f.q2'], 1 - i / 100, 1 - (i - 1) / 100);
            passes(10);
        }
        tick = 2060;
        knobTurned(`${box}.k1`, ['f.q2'], 0.01, 0.02);
        const { points } = useMove.getState().move!.dials[0]!;
        expect(evaluateAutomation(points, 2000, 'Linear')).toBeCloseTo(0.02);
        expect(evaluateAutomation(points, 2059, 'Linear')).toBeLessThan(0.021);
        // The round before is there still, where this one has not been.
        expect(evaluateAutomation(points, 3000, 'Linear')).toBeCloseTo(0.5, 1);
    });

    it('is taken while the hand still turns, and the hand goes on over the line', () => {
        sweep('k1', [CUTOFF], 5000);
        expect(useMove.getState().move).toMatchObject({ held: true });
        // The other hand is at the mouse already.
        lookAtMove(true);
        expect(keepMove()).toHaveLength(1);
        const kept = lanes().find(({ ref }) => ref === CUTOFF)!.points;
        for (let i = 1; i <= 50; i++) {
            knobTurned(`${box}.k1`, [CUTOFF], 5000 - 80 * i, 5080 - 80 * i);
            passes(10);
        }
        passes(700);
        expect(useMove.getState().move).toBeNull();
        expect(lanes().filter(({ ref }) => ref === CUTOFF)).toHaveLength(1);
        expect(lanes().find(({ ref }) => ref === CUTOFF)!.points).not.toEqual(kept);
        expect(undos()).toBe(2);
    });

    it('does not go away while someone looks at it', () => {
        sweep('k1', [CUTOFF], 5000);
        lookAtMove(true);
        passes(20_000);
        expect(useMove.getState().move).toMatchObject({ held: false });
        lookAtMove(false);
        passes(5000);
        expect(useMove.getState().move).toBeNull();
    });

    it('that is worn and trembles is no hand', () => {
        const worn = (value: number) => knobTurned(`${box}.f1`, ['f.q'], value, 0.5);
        worn(0.51);
        passes(1000);
        const points = line().points;
        for (let i = 0; i < 20; i++) {
            worn(i % 2 ? 0.51 : 0.5);
            passes(100);
        }
        expect(line().points).toEqual(points);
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
