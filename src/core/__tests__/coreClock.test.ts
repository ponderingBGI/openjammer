/** Drum machines over MIDI's clock as the page sees them: what the engine says, and what this computer remembers. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreAnswer, CoreSession } from '../CoreSession';
import { attachCoreClock, leader, machineName, nextWay, parseClockLine, setCoreClock, tempoIsShared, useCoreClock, type Machine } from '../coreClock';

const OK: CoreAnswer = { ok: true, lines: [], reasons: [] };

function engine(lines: readonly string[]) {
    let heard = (_: string) => {};
    const request = vi.fn((asked: string) => {
        if (asked === 'clock') lines.forEach((line) => heard(line));
        return Promise.resolve(OK);
    });
    const session = { status: 'live', request, on: (event: string, fn: (rest: string) => void) => { if (event === 'clock') heard = fn; return () => {}; } };
    return { session: session as unknown as CoreSession, request, say: (rest: string) => heard(rest) };
}

const machine = (leads: Machine['leads'], follows: Machine['follows'], port = 'Rhythm'): Machine => ({ port, leads, follows, waits: false });

let off = () => {};
afterEach(() => {
    off();
    localStorage.clear();
});

describe('MIDI clock', () => {
    it('reads the lines of the engine', () => {
        expect(parseClockLine('"TR-8S:TR-8S MIDI 1" leads=off follows=off')).toEqual(machine('off', 'off', 'TR-8S:TR-8S MIDI 1'));
        expect(parseClockLine('"A \\"B\\"" leads=on follows=no waits=1')).toEqual({ port: 'A "B"', leads: 'on', follows: 'no', waits: true });
        expect(parseClockLine('"Rhythm" gone')).toEqual({ port: 'Rhythm' });
        expect(parseClockLine('nonsense')).toBeNull();
    });

    it('goes from leading to following to neither, as far as the machine can', () => {
        expect(nextWay(machine('off', 'off'))).toBe('from');
        expect(nextWay(machine('on', 'off'))).toBe('to');
        expect(nextWay(machine('on', 'no'))).toBe('off');
        expect(nextWay(machine('no', 'off'))).toBe('to');
        expect(nextWay(machine('off', 'on'))).toBe('off');
    });

    it('offers devices, and not the ports a driver adds beside them', () => {
        expect(machineName(machine('no', 'off', 'TR-8S:TR-8S MIDI 1'))).toBe('TR-8S');
        expect(machineName(machine('no', 'off', 'Minilab3:Minilab3 MCU/HUI'))).toBeNull();
        expect(machineName(machine('no', 'off', 'Midi Through:Midi Through Port-0'))).toBeNull();
        expect(machineName(machine('no', 'off', 'Minilab3:Minilab3 DIN THRU'))).toBe('Minilab3 DIN THRU');
    });

    it('is chosen again on this computer until it is let go', async () => {
        const first = engine(['"Rhythm" leads=off follows=off', '"Bass" leads=no follows=off']);
        off = attachCoreClock(first.session);
        await vi.waitFor(() => expect(useCoreClock.getState().machines.map(({ port }) => port)).toEqual(['Bass', 'Rhythm']));
        expect(tempoIsShared()).toBe(false);
        first.say('"Rhythm" leads=on follows=off');
        await setCoreClock(first.session, 'Rhythm', 'from');
        expect(leader(useCoreClock.getState().machines)?.port).toBe('Rhythm');
        expect(tempoIsShared()).toBe(true);
        // Pulled out, the tempo is the song's again.
        first.say('"Rhythm" leads=on follows=no waits=1');
        expect(tempoIsShared()).toBe(false);
        first.say('"Bass" gone');
        expect(useCoreClock.getState().machines).toHaveLength(1);
        off();
        const next = engine([]);
        off = attachCoreClock(next.session);
        await vi.waitFor(() => expect(next.request).toHaveBeenCalledWith('clock from "Rhythm"'));
        await setCoreClock(next.session, 'Rhythm', 'off');
        off();
        const last = engine([]);
        off = attachCoreClock(last.session);
        await vi.waitFor(() => expect(last.request).toHaveBeenCalled());
        expect(last.request).toHaveBeenCalledExactlyOnceWith('clock');
    });
});
