/** Devices the engine opens itself, as on the desktop: what is played on one is seen on its card. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreGraphBinding } from '../coreGraph';
import { attachDevices } from '../coreDevices';
import { useCoreLive } from '../coreLiveStore';
import { docFromLines } from '../protocol';
import { useDevices } from '../../midi/deviceStore';
import * as turns from '../../song/turns';

const PORT = 'Minilab3 MIDI';

/** A session of an engine with devices of its own, that says what the test has it say. */
function engine() {
    const on = new Map<string, (...said: never[]) => void>();
    const note = vi.fn();
    const session = {
        status: 'live',
        patch: docFromLines(['node m midi.in name="Minilab3" map="k1=74:0..1~0.5"', 'node synth audio.poly', 'wire m.notes -> synth.notes', 'wire m.k1 -> synth.level']),
        insides: new Map(),
        on: (event: string, run: (...said: never[]) => void) => (on.set(event, run), () => on.delete(event)),
        request: () => Promise.resolve({ ok: true, lines: [] }),
        midiInputs: () => Promise.resolve([{ n: 1, name: PORT }]),
        note,
    };
    const model = () => ({ patch: session.patch, kinds: new Map() });
    const detach = attachDevices({ session, model, hub: { get: () => undefined }, applyEdit: () => Promise.resolve({ ok: true }) } as unknown as CoreGraphBinding);
    return { note, detach, say: (event: string, ...said: unknown[]) => on.get(event)!(...(said as never[])) };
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

    it('tells the song which dials a knob turns, and to what', () => {
        const turned = vi.spyOn(turns, 'knobTurned').mockImplementation(() => {});
        const made = engine();
        detach = made.detach;
        made.say('heard', PORT, [0xb0, 74, 127]);
        made.say('heard', PORT, [0xb0, 74, 0]);
        made.say('heard', PORT, [0xb0, 75, 64]);
        expect(turned.mock.calls).toEqual([['m.k1', ['synth.level'], 1, 0.5], ['m.k1', ['synth.level'], 0, 1]]);
        turned.mockRestore();
    });
});
