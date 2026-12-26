/** What the pads of a device show, and what is said to them. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { MINILAB_3 } from '../../midi/minilab3';
import { tellHeard, useDevices } from '../../midi/deviceStore';
import { readSource } from '../../midi/devices';
import { lightsAt, lightsOf, vivid } from '../../midi/lights';
import { useCoreClock } from '../coreClock';
import { attachDeviceLights, buttonLight, playedBetween, talkLight, type Now } from '../deviceLights';
import { closePatch, openPatch } from './corePatch';
import type { Arrangement } from '../../song/types';

const REST: Now = { t: 0, rolls: false, records: false, loops: false, clicks: false, beat: null, talk: null, mic: () => true };
const bright = (colour: readonly number[]) => Math.max(...colour);
const lights = lightsOf('arturia-minilab3')!;

describe('the lights of a MiniLab 3', () => {
    it('are its pads in both banks, and the buttons they are with Shift', () => {
        expect(lights.all).toHaveLength(21);
        expect(lightsAt(lights, readSource('n43|51@10')!)).toEqual(['n43', 'n51']);
        expect(lightsAt(lights, readSource('107')!)).toEqual(['107']);
        expect(lightsAt(lights, readSource('74|86')!)).toEqual([]);
        expect(lightsAt(lights, readSource('n40@1')!)).toEqual([]);
    });

    it('are said as the device takes them', () => {
        expect(lights.say('n36', [1, 0, 0])).toBe('f000206b7f42020216347f0000f7');
        expect(lights.say('107', [0, 1, 0])).toBe('f000206b7f4202021659007f00f7');
    });

    it('show a pale colour as the colour it is, and a grey as white', () => {
        expect(vivid([0.9, 0.8, 0.6])[2]).toBeLessThan(0.4);
        expect(vivid([0.5, 0.5, 0.5])).toEqual([1, 1, 1]);
        expect(vivid([0, 0, 0])).toEqual([0, 0, 0]);
    });
});

describe('the lights of other devices', () => {
    const says = (device: string, control: string, colour: readonly [number, number, number], port = 'mk3') => lightsOf(device, port)!.say(control, colour);

    it('are told in the way of each', () => {
        expect(says('novation-launchpad-mk2', 'n11', [1, 0, 0])).toBe('f000202902180b0b3f0000f7');
        expect(says('novation-launchpad-pro-mk3', '91', [0, 1, 0])).toBe('f0002029020e03035b007f00f7');
        expect(says('novation-launchpad', '104', [1, 0, 0])).toBe('b0680f');
        expect(says('novation-launchpad', 'n0', [0, 1, 0])).toBe('90003c');
        expect(says('akai-apc-mini-mk2', 'n5', [1, 1, 1])).toBe('f0477f4f2400080505017e017e017ef7');
        expect(says('korg-nanokontrol2', '41', [0, 1, 0])).toBe('bf297f');
        // The lamp of the first button in the row is 0, and the button sends 8.
        expect(says('behringer-x-touch-mini', 'n8', [1, 0, 0])).toBe('9a0001');
        expect(says('djtechtools-midi-fighter-twister', '3', [0, 0, 0])).toBe('b10300 b20311');
    });

    it('take the colour of a palette that is the nearest, and the first number for none', () => {
        expect(says('novation-launchpad-mini-mk3', 'n36', [0, 0, 0])).toBe('902400');
        const red = parseInt(says('akai-apc40-mk2', 'n0', [1, 0, 0]).slice(4), 16);
        expect(red).toBe(5);
    });

    it('leave what rests dark where a lamp is only on or off', () => {
        const rests = buttonLight('play', REST);
        expect(says('akai-midimix', 'n1', rests as never)).toBe('900100');
        expect(says('akai-midimix', 'n1', [0, 1, 0])).toBe('90017f');
    });

    it('go around a knob as far as it is turned, and are the right one of two on one number', () => {
        const twister = lightsOf('djtechtools-midi-fighter-twister')!;
        expect(twister.rings!.say('3', 0.5)).toBe('b00340');
        expect(lightsAt(twister, readSource('3@1')!)).toEqual(['3']);
        expect(lightsAt(twister, readSource('3@4')!)).toEqual([]);
        expect(lightsOf('behringer-x-touch-mini')!.rings!.say('1', 1)).toBe('ba090d');
    });

    it('are none for an older device of the same name', () => {
        expect(lightsOf('novation-launchpad-mini-mk3', 'Launchpad Mini')).toBeUndefined();
        expect(lightsOf('novation-launchpad-mini-mk3', 'Launchpad Mini MK3 LPMiniMK3 MIDI')).toBeDefined();
    });
});

describe('a pad that presses a button', () => {
    it('is lit while that is on, and low else', () => {
        expect(bright(buttonLight('play', REST))).toBeLessThan(0.5);
        expect(bright(buttonLight('play', { ...REST, rolls: true }))).toBe(1);
        expect(bright(buttonLight('loop', { ...REST, loops: true }))).toBe(1);
        const track = { colour: [0, 0, 1] as const, mute: false, solo: false };
        expect(buttonLight('mute.bass', REST, track)).toEqual([0, 0, 1]);
        expect(bright(buttonLight('mute.bass', REST, { ...track, mute: true }))).toBeLessThan(0.5);
    });

    it('blinks for a microphone that is too loud, and for nothing else', () => {
        const loud = { ...REST, tooLoud: () => true };
        expect([bright(buttonLight('mic', { ...loud, t: 0 })) > 0.9, bright(buttonLight('mic', { ...loud, t: 200 })) > 0.9]).toEqual([true, false]);
        expect(bright(buttonLight('mic', { ...REST, t: 200 }))).toBe(1);
    });

    it('goes with the beat for Tap', () => {
        const tap = (beat: number) => bright(buttonLight('tap', { ...REST, rolls: true, beat }));
        expect(tap(0)).toBe(1);
        expect(tap(0.9)).toBeLessThan(0.5);
    });

    it('says how the assistant is: there, muted, at work', () => {
        const talk = { up: true, muted: false, works: false, level: 0 };
        expect(bright(talkLight(REST))).toBeLessThan(0.5);
        expect(bright(talkLight({ ...REST, talk }))).toBeGreaterThan(0.7);
        const [red, green] = talkLight({ ...REST, talk: { ...talk, muted: true } });
        expect([red > 0, green]).toEqual([true, 0]);
        const works = { ...REST, talk: { ...talk, works: true } };
        expect(bright(talkLight({ ...works, t: 700 }))).toBeGreaterThan(bright(talkLight(works)));
    });
});

describe('what the song plays', () => {
    const song = (clip: object, mute = false) => ({
        name: '', tempoBpm: 120, graph: { nodes: [], connections: [] },
        sources: { beat: { id: 'beat', kind: 'midi', name: '', lengthTick: 960, notes: [{ tick: 0, durTick: 10, pitch: 36, vel: 64 }, { tick: 480, durTick: 10, pitch: 38 }] } },
        tracks: [{ ref: 'kit', mute, clips: [{ sourceId: 'beat', startTick: 1000, lengthTick: 960, ...clip }] }],
    }) as unknown as Arrangement;
    const keys = (from: number, to: number, clip = {}, mute = false) => playedBetween(song(clip, mute), 'kit', from, to).map(({ key }) => key);

    it('is each note once, as the song comes by', () => {
        expect(keys(990, 1010)).toEqual([36]);
        expect(keys(1010, 1470)).toEqual([]);
        expect(keys(1470, 1490)).toEqual([38]);
        expect(keys(1960, 2500)).toEqual([]);
        expect(keys(990, 1010, {}, true)).toEqual([]);
    });

    it('comes again in every round of a loop, and not before a clip that was cut', () => {
        const round = { round: 960, lengthTick: 3840 };
        expect(keys(2910, 2930, round)).toEqual([36]);
        expect(keys(3390, 3410, round)).toEqual([38]);
        expect(keys(990, 1010, { sourceStart: 480 })).toEqual([38]);
    });
});

describe('a pad that plays a drum', () => {
    const PORT = 'Minilab3 MIDI';
    let off = () => {};
    afterEach(() => { off(); closePatch(); vi.restoreAllMocks(); useDevices.setState({ library: [], here: [] }); useCoreClock.setState({ machines: [] }); });
    /** What is said to the lights, one word a time they change. */
    const attached = async () => {
        useCoreClock.setState({ machines: [{ port: PORT }] as never });
        const { session } = await openPatch([`node pads midi.in name="${PORT}"`, 'node kit audio.drums', 'wire pads.pads -> kit.notes']);
        useDevices.setState({ library: [MINILAB_3], here: [PORT], learned: {}, drawn: {} });
        const said: string[] = [];
        vi.spyOn(session, 'request').mockImplementation(async (line) => {
            if (line.startsWith('lights ')) said.push(line);
            return { ok: true, lines: [], reasons: [], undo: [] } as never;
        });
        off = attachDeviceLights(session, { subscribe: () => () => {} } as never);
        return { session, said };
    };

    it('flashes for a hit on the card in this window', async () => {
        const { session, said } = await attached();
        const before = said.length;
        void session.note('note kit on 36 0.9');
        await vi.waitFor(() => expect(said.length).toBeGreaterThan(before));
    });

    it('is not held down for good when its device is pulled out', async () => {
        const { said } = await attached();
        tellHeard(PORT, { what: 'note', number: 36, channel: 10, value: 1, raw: 127 });
        useDevices.setState({ here: [] });
        useDevices.setState({ here: [PORT] });
        await new Promise((resolve) => { setTimeout(resolve, 500); });
        const before = said.length;
        await new Promise((resolve) => { setTimeout(resolve, 300); });
        expect(said.length).toBe(before);
        // At rest, and not as bright as while it is struck.
        const last = said.filter((line) => line.includes('02021634')).at(-1)!;
        expect(last).toBe(said.find((line) => line.includes('02021634'))!);
    });
});
