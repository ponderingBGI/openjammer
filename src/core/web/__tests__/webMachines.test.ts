/** What a page sends to synthesizers and drum machines, and when. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { heardAt, WebMachines } from '../webMachines';

const sent: Array<[port: string, bytes: number[], time: number]> = [];
vi.mock('../../../midi/webMidi', () => ({
    webOutput: (name: string) => {
        if (name === 'Gone') return undefined;
        return {
            send: (bytes: Uint8Array, time: number) => {
                if (name === 'Pulled') throw new Error('it is closed');
                sent.push([name, [...bytes], time]);
            },
        };
    },
}));

const context = (contextTime: number, performanceTime: number) => ({ getOutputTimestamp: () => ({ contextTime, performanceTime }), currentTime: 2, sampleRate: 48_000, baseLatency: 0.01, outputLatency: 0.02 });
const said = (...lines: string[]) => new TextEncoder().encode(lines.map((line) => `${line}\n`).join(''));

beforeEach(() => {
    sent.length = 0;
    vi.spyOn(performance, 'now').mockReturnValue(5000);
});
afterEach(() => vi.restoreAllMocks());

it('sends each message when its frame is heard, to the machine it is for', () => {
    // What it plays at 1.9 s of its own time is heard at 5000.
    new WebMachines(context(1.9, 5000)).play(2, said('0 c204 Minilogue MIDI 2', '48 923c7f Minilogue MIDI 2', '48 99247f TR-8S'));
    expect(sent.map(([port, bytes]) => [port, bytes])).toEqual([['Minilogue MIDI 2', [0xc2, 4]], ['Minilogue MIDI 2', [0x92, 60, 127]], ['TR-8S', [0x99, 36, 127]]]);
    [5100, 5101, 5101].forEach((time, n) => expect(sent[n]![2]).toBeCloseTo(time, 6));
});

it('goes by the delay the browser says, where it does not say yet what is heard', () => {
    expect(heardAt(context(0, 0), 2.1)).toBeCloseTo(5130, 6);
});

it('lets go of the keys that are down, and not before the last of them is', () => {
    const machines = new WebMachines(context(1.9, 5000));
    machines.play(2, said('0 903c7f Synth', '0 904064 Synth', '0 b04a10 Synth', '64 803c00 Synth'));
    sent.length = 0;
    machines.letGo();
    machines.letGo();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.slice(0, 2)).toEqual(['Synth', [0x80, 64, 0]]);
    expect(sent[0]![2]).toBeGreaterThanOrEqual(5100);
});

it('plays on when a machine is pulled out', () => {
    new WebMachines(context(1.9, 5000)).play(2, said('0 903c7f Gone', '0 903c7f Pulled', '0 903c7f Synth'));
    expect(sent).toHaveLength(1);
});
