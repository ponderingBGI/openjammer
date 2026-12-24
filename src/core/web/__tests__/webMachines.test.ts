/** What a page sends to synthesizers and drum machines, and when. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { heardAt, WebMachines } from '../webMachines';

const sent: Array<[port: string, bytes: number[], time: number | undefined]> = [];
vi.mock('../../../midi/webMidi', () => ({
    webOutput: (name: string) => {
        if (name === 'Gone') return undefined;
        return {
            send: (bytes: Uint8Array, time?: number) => {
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

/** What was sent for a moment of the sound, and not at once as a machine begins. */
const timed = () => sent.filter(([, , time]) => time !== undefined).map(([port, bytes]) => [port, bytes]);
/** Lets go of everything on a machine: three messages a channel. */
const BEGIN = 48;

it('sends each message when its frame is heard, to the machine it is for', () => {
    // What it plays at 1.9 s of its own time is heard at 5000.
    new WebMachines(context(1.9, 5000)).play(2, said('0 c204 Minilogue MIDI 2', '48 923c7f Minilogue MIDI 2', '48 99247f TR-8S'));
    expect(timed()).toEqual([['Minilogue MIDI 2', [0xc2, 4]], ['Minilogue MIDI 2', [0x92, 60, 127]], ['TR-8S', [0x99, 36, 127]]]);
    const times = sent.flatMap(([, , time]) => time ?? []);
    [5100, 5101, 5101].forEach((time, n) => expect(times[n]).toBeCloseTo(time, 6));
});

it('goes by the delay the browser says, where it does not say yet what is heard', () => {
    expect(heardAt(context(0, 0), 2.1)).toBeCloseTo(5130, 6);
});

it('never lets go of a key before it is pressed, though the time the browser says shakes', () => {
    const shaky = context(1.9, 5000);
    const machines = new WebMachines(shaky);
    machines.play(2, said('0 903c7f Synth'));
    shaky.getOutputTimestamp = () => ({ contextTime: 1.9, performanceTime: 4990 });
    machines.play(2.001, said('0 803c00 Synth'));
    const [on, off] = sent.flatMap(([, , time]) => time ?? []);
    expect(off).toBeGreaterThanOrEqual(on!);
});

it('lets go of the keys, the pedals, the bend and the wheel that are down, once, and not before the last key is', () => {
    const machines = new WebMachines(context(1.9, 5000));
    machines.play(2, said('0 903c7f Synth', '0 904064 Synth', '0 b04a10 Synth', '0 b0407f Synth', '0 e17f7f Synth', '0 b10150 Synth', '64 803c00 Synth'));
    sent.length = 0;
    machines.letGo();
    machines.letGo();
    expect(timed()).toEqual([['Synth', [0x80, 64, 0]], ['Synth', [0xb0, 64, 0]], ['Synth', [0xe1, 0, 64]], ['Synth', [0xb1, 1, 0]]]);
    expect(sent[0]![2]).toBeGreaterThanOrEqual(5100);
});

it('lets go of what an earlier page left on, the first time it plays a machine', () => {
    const machines = new WebMachines(context(1.9, 5000));
    machines.play(2, said('0 923c7f Synth', '0 933c7f Synth'));
    expect(sent.slice(0, 3).map(([, bytes]) => bytes)).toEqual([[0xb0, 64, 0], [0xe0, 0, 64], [0xb0, 123, 0]]);
    expect(sent.findIndex(([, , time]) => time !== undefined)).toBe(BEGIN);
    expect(sent).toHaveLength(BEGIN + 2);
});

it('tells a machine that is back its sound and its knobs, and leaves no key on it', () => {
    const machines = new WebMachines(context(1.9, 5000));
    machines.plugged(['Synth', 'Never played']);
    machines.play(2, said('0 c204 Synth', '0 b24a10 Synth', '0 b2407f Synth', '0 923c7f Synth', '0 b24a20 Synth'));
    machines.plugged(['Never played']);
    sent.length = 0;
    machines.plugged(['Synth', 'Never played']);
    expect(sent.slice(BEGIN).map(([port, bytes]) => [port, bytes])).toEqual([['Synth', [0xc2, 4]], ['Synth', [0xb2, 74, 32]]]);
    machines.letGo();
    expect(timed()).toEqual([]);
});

it('plays on when a machine is pulled out', () => {
    new WebMachines(context(1.9, 5000)).play(2, said('0 903c7f Gone', '0 903c7f Pulled', '0 903c7f Synth'));
    expect(timed()).toEqual([['Synth', [0x90, 60, 127]]]);
});
