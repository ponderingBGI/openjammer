/** Devices the engine opens itself, as on the desktop: what is played on one is seen on its card. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreGraphBinding } from '../coreGraph';
import { attachDevices, settleKnobs, turnedBy } from '../coreDevices';
import { useCoreLive } from '../coreLiveStore';
import { docFromLines } from '../protocol';
import { loadLibrary, useDevices } from '../../midi/deviceStore';
import * as presses from '../presses';
import * as turns from '../../song/turns';

const PORT = 'Minilab3 MIDI';

/** A session of an engine with devices of its own, that says what the test has it say. */
function engine(level: readonly string[] = ['wire m.k1 -> synth.level'], does = 'does=""') {
    const on = new Map<string, (...said: never[]) => void>();
    const note = vi.fn();
    const session = {
        status: 'live',
        patch: docFromLines([`node m midi.in name="Minilab3" map="k1=74:0..1~0.5" ${does}`, 'node synth audio.poly', 'wire m.notes -> synth.notes', ...level]),
        insides: new Map(),
        on: (event: string, run: (...said: never[]) => void) => (on.set(event, run), () => on.delete(event)),
        request: () => Promise.resolve({ ok: true, lines: [] }),
        midiInputs: () => Promise.resolve([{ n: 1, name: PORT }]),
        note,
    };
    const model = () => ({ patch: session.patch, kinds: new Map() });
    const listening = new Map<string, (value: string) => void>();
    const hub = { subscribe: (ref: string, listener: (value: string) => void) => (listening.set(ref, listener), () => listening.delete(ref)), turned: (ref: string, value: number) => listening.get(ref)?.(String(value)) };
    const written: string[] = [];
    const applyEdit = (lines: (model: unknown) => string[] | null) => (written.push(...lines(model()) ?? []), Promise.resolve({ ok: true }));
    const binding = { session, model, hub, applyEdit } as unknown as CoreGraphBinding;
    const detach = attachDevices(binding);
    return { binding, note, detach, listening, written, say: (event: string, ...said: unknown[]) => on.get(event)!(...(said as never[])) };
}

const lit = () => useCoreLive.getState().heldByOthers.m ?? [];

describe('a device the engine hears', () => {
    let detach = () => {};
    afterEach(() => {
        detach();
        useCoreLive.setState({ heldByOthers: {}, holdsByOthers: {} });
        useDevices.setState({ here: [] });
    });

    it('lights the keys that are down on it, and plays none of them a second time', () => {
        const made = engine();
        detach = made.detach;
        for (const key of [57, 64, 67]) made.say('heard', PORT, [0x90, key, 100]);
        expect(lit()).toEqual([57, 64, 67]);
        made.say('heard', PORT, [0x80, 64, 0]);
        made.say('heard', 'Another Box', [0x90, 50, 100]);
        expect(lit()).toEqual([57, 67]);
        // Pulled out with keys down: the engine lets them go, and so does the card.
        made.say('midi', 'closed', PORT);
        expect(lit()).toEqual([]);
        expect(made.note).not.toHaveBeenCalled();
    });

    it('lights nothing for another port of the same device, which the engine does not play from', () => {
        const made = engine();
        detach = made.detach;
        useDevices.setState({ here: ['Minilab3 ALV', PORT] });
        made.say('heard', 'Minilab3 ALV', [0x90, 60, 100]);
        expect(lit()).toEqual([]);
        made.say('heard', PORT, [0x90, 60, 100]);
        expect(lit()).toEqual([60]);
    });

    it('presses the button on the screen that a pad or its own transport is for, once, and as it goes down', async () => {
        await loadLibrary();
        const press = vi.spyOn(presses, 'press').mockImplementation(() => {});
        // One from before its own buttons were known gets them, and the first press counts already.
        let made = engine(undefined, '');
        made.say('heard', PORT, [0xb0, 107, 127]);
        made.say('heard', PORT, [0xb0, 107, 0]);
        expect(press.mock.calls.map(([word]) => word)).toEqual(['play']);
        expect(made.written).toContain('set m.does "loop=105 stop=106 play=107 record=108 tap=109"');
        made.detach();
        press.mockClear();
        made = engine(['node two midi.in name="Minilab3" does="loop=n40@10"'], 'does="loop=n40@10 click=64"');
        detach = made.detach;
        for (const bytes of [[0x99, 40, 3], [0x89, 40, 0], [0x90, 40, 90], [0xb0, 64, 30], [0xb0, 64, 127], [0xb0, 107, 127]]) made.say('heard', PORT, bytes);
        expect(press.mock.calls.map(([word]) => word)).toEqual(['loop', 'click']);
        press.mockRestore();
    });

    it('tells the song which dials a knob turns, and to what', () => {
        const turned = vi.spyOn(turns, 'knobTurned').mockImplementation(() => {});
        const made = engine();
        detach = made.detach;
        // Another control, which turns nothing.
        made.say('heard', PORT, [0xb0, 75, 64]);
        expect(made.listening.size).toBe(0);
        // What it gives is the engine's to say: a knob that stands elsewhere takes its dial along from there.
        made.say('heard', PORT, [0xb0, 74, 0]);
        made.listening.get('m.k1')!('0.5');
        expect(turned).not.toHaveBeenCalled();
        made.say('heard', PORT, [0xb0, 74, 1]);
        made.listening.get('m.k1')!('0.52');
        made.listening.get('m.k1')!('0.55');
        // The hand rests, and a line of the song takes the knob along.
        const later = performance.now() + 500;
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => later);
        made.listening.get('m.k1')!('0.7');
        expect(turned.mock.calls).toEqual([['m.k1', ['synth.level'], 0.52, 0.5], ['m.k1', ['synth.level'], 0.55, 0.52]]);
        clock.mockRestore();
        turned.mockRestore();
    });

    it('tells the song of the dial itself where something moves that too', () => {
        const turned = vi.spyOn(turns, 'knobTurned').mockImplementation(() => {});
        const made = engine(['node lfo ctl.lfo', 'node s ctl.sway', 'wire lfo.value -> s.by', 'wire m.k1 -> s.at', 'wire s.move -> synth.level']);
        detach = made.detach;
        made.say('heard', PORT, [0xb0, 74, 1]);
        made.listening.get('m.k1')!('0.5');
        made.listening.get('m.k1')!('0.52');
        expect(turned.mock.calls).toEqual([['m.k1', ['synth.level'], 0.52, 0.5]]);
        turned.mockRestore();
    });

    it('puts a dial that is turned on the screen where the hand has it, and writes down where either hand left it', () => {
        vi.useFakeTimers();
        const turned = vi.spyOn(turns, 'knobTurned').mockImplementation(() => {});
        const made = engine();
        detach = made.detach;
        turnedBy(made.binding, 'synth', 'm.k1')!.turn(1.7);
        expect(made.note.mock.calls).toEqual([['note m put k1 1']]);
        // Told at once, without waiting for the engine's word.
        expect(turned.mock.calls).toEqual([['m.k1', ['synth.level'], 1, 0.5]]);
        made.say('heard', PORT, [0xb0, 74, 100]);
        made.listening.get('m.k1')!('0.8');
        // The fader is known by both its numbers from its first word on; where it was left waits until it rests.
        expect(made.written).toEqual(['set m.map "k1=74|86~0.5"']);
        vi.advanceTimersByTime(1000);
        expect(made.written.slice(1)).toEqual(['set m.map "k1=74~0.8"']);
        expect(made.listening.size).toBe(0);
        // An edit that comes before the hand rests finds where it is; nothing is written after it.
        made.written.length = 0;
        turnedBy(made.binding, 'synth', 'm.k1')!.turn(0.3);
        settleKnobs(made.binding);
        expect(made.written).toEqual(['set m.map "k1=74~0.3"']);
        vi.advanceTimersByTime(1000);
        expect(made.written).toHaveLength(1);
        turned.mockRestore();
        vi.useRealTimers();
    });
});
