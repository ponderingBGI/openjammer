import { describe, expect, it } from 'vitest';
import library from '../library.json';
import { entryFor, joined, mapBack, outputsOf, readMap, widened, writeMap } from '../controls';
import { controlFor, deviceOf, keptName, nameMatches, portNamed, playedPorts, readMessage, readSource, shownName, type Control, type Device, type Drawing } from '../devices';
import { MINILAB_3 } from '../minilab3';
import { drawnSize, faceOf, learn, touched, type Sent } from '../learn';

const DEVICES = [MINILAB_3, ...(library as unknown as Device[])];
const cc = (number: number, raw: number, channel = 1) => readMessage([0xb0 + channel - 1, number, raw])!;
const note = (number: number, raw = 100, channel = 1) => readMessage([0x90 + channel - 1, number, raw])!;

describe('the library', () => {
    it('says for each control what it sends, and draws a device whole or not at all', () => {
        expect(DEVICES.length).toBeGreaterThan(40);
        for (const device of DEVICES) {
            for (const pattern of [...device.ports, ...(device.prefer ?? []), ...(device.avoid ?? [])]) expect(() => new RegExp(pattern, 'i'), device.name).not.toThrow();
            for (const [type, label, source, ...place] of device.controls) {
                expect(readSource(source), `${device.name}: ${type} ${label} ${source}`).not.toBeNull();
                expect(place, `${device.name}: ${label}`).toHaveLength(device.height === undefined ? 0 : 4);
            }
        }
    });

    it('knows a MiniLab 3 by any system\'s name for it, and plays from the port its keys are on', () => {
        const linux = ['Minilab3:Minilab3 MIDI 24:0', 'Minilab3:Minilab3 DIN THRU 24:1', 'Minilab3:Minilab3 MCU/HUI 24:2', 'Minilab3:Minilab3 ALV 24:3'];
        for (const port of ['Minilab3 MIDI', 'Arturia MiniLab 3', linux[0]!, '2- Minilab3 MIDI']) expect(deviceOf(DEVICES, port)?.name, port).toBe('Arturia MiniLab 3');
        expect(playedPorts(DEVICES, linux)).toEqual([linux[0]]);
        expect(playedPorts(DEVICES, ['Midi Through:Midi Through Port-0 14:0', 'Weird Box'])).toEqual(['Weird Box']);
    });

    it('hears every knob, fader and pad of a MiniLab 3 in both of its modes and both banks', () => {
        const named = (heard: ReturnType<typeof cc>) => { const [type, label] = MINILAB_3.controls[controlFor(MINILAB_3.controls, heard)] ?? []; return `${type} ${label}`; };
        for (const knobs of [[74, 71, 76, 77, 93, 18, 19, 16], [86, 87, 89, 90, 110, 111, 116, 117]]) expect(knobs.map((n) => named(cc(n, 64)))).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `knob ${n}`));
        for (const faders of [[82, 83, 85, 17], [14, 15, 30, 31]]) expect(faders.map((n) => named(cc(n, 64)))).toEqual([1, 2, 3, 4].map((n) => `fader ${n}`));
        for (const bank of [36, 44]) expect(Array.from({ length: 8 }, (_, i) => named(note(bank + i, 100, 10)))).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `pad ${n}`));
        // The same key played on the keyboard is a key, and the second job of a pad is no new control.
        expect(named(note(48))).toBe('keys Keys');
        expect(touched(MINILAB_3, 'Minilab3 MIDI', [], new Map(), cc(107, 127))).toEqual([]);
    });

    it('keeps a name that hears the device on another computer and at another number', () => {
        expect(keptName('Minilab3:Minilab3 MIDI 24:0')).toBe('Minilab3 MIDI');
        expect(nameMatches(keptName('Minilab3:Minilab3 MIDI 24:0'), 'Minilab3:Minilab3 MIDI 20:0')).toBe(true);
        expect(nameMatches('', 'Minilab3 MIDI')).toBe(false);
    });

    it('takes the port that is played from when a name fits several, as the engine does', () => {
        const linux = ['Minilab3:Minilab3 ALV 28:3', 'Minilab3:Minilab3 MCU/HUI 28:2', 'Minilab3:Minilab3 DIN THRU 28:1', 'Minilab3:Minilab3 MIDI 28:0'];
        expect(portNamed('Minilab3', linux)).toBe(linux[3]);
        expect(portNamed('minilab3 alv', linux)).toBe(linux[0]);
        expect(portNamed('launch', ['MIDIIN2 (Launchkey)', 'Launchkey'])).toBe('Launchkey');
        expect(portNamed('din box', ['DIN Box DAW', 'DIN Box A', 'DIN Box B'])).toBe('DIN Box A');
        expect(portNamed('keys', ['Keys DAW'])).toBe('Keys DAW');
        expect(portNamed('Keystep', linux)).toBeUndefined();
        expect(shownName('Weird Box:Weird Box MIDI 1 28:0')).toBe('Weird Box');
        expect(shownName('TR-8S MIDI OUT')).toBe('TR-8S');
    });
});

describe('the map', () => {
    it('reads what the engine reads and writes it back in order', () => {
        const map = readMap('p1=n36@10 k1=74 k2=71:20..20000x~440, x=3 k3=200 k4=');
        expect([...map.keys()]).toEqual(['p1', 'k1', 'k2']);
        expect(map.get('k2')).toEqual({ source: '71', low: 20, high: 20000, ratio: true, start: 440 });
        expect(writeMap(map)).toBe('k1=74 k2=71:20..20000x~440 p1=n36@10');
    });

    it('sweeps an input from end to end, and holds its value until a hand moves the control', () => {
        expect(entryFor('74', { min: 20, max: 20000, now: 1000 })).toMatchObject({ low: 20, high: 20000, ratio: true, start: 1000 });
    });

    it('gives a control one more output where it turns a second thing of another range', () => {
        const controls: Control[] = [['knob', '1', '74']];
        const map = readMap('k1=74~0.5');
        const second = joined({ controls, map, output: 'k1', first: -1, input: { name: 'cutoff', min: 20, max: 20000, now: 1000 }, read: (output) => output === 'k1' })!;
        expect(second.output).toBe('k2');
        expect(writeMap(second.map)).toBe('k1=74~0.5 k2=74:20..20000x~1000 k2!');
    });

    it('joins the two numbers of one control in a map that knew only one', () => {
        const controls: Control[] = [['knob', '1', '74|86'], ['fader', '1', '82|14'], ['knob', '2', '71']];
        expect(writeMap(widened(readMap('k1=86:20..20000x~440 k2=71 f1=82~0.5 k9=50'), controls)!)).toBe('k1=74|86:20..20000x~440 k2=71 k9=50 f1=82|14~0.5');
        expect(widened(readMap('k1=74|86 f1=82|14'), controls)).toBeNull();
        // Two things someone gave the two numbers stay two.
        expect(widened(readMap('k1=74 k2=86'), controls)).toBeNull();
    });

    it('has an output for the control under the hand, however many the device has', () => {
        const controls = Array.from({ length: 60 }, (_, i): Control => ['button', '', String(i + 2)]);
        const outputs = outputsOf(controls, new Map());
        expect(outputs.filter((own) => own.length)).toHaveLength(48);
        expect(outputs[59]).toEqual([]);
        expect(outputsOf(controls, new Map(), 59)[59]).toHaveLength(1);
    });
});

describe('learning a device by the hands on it', () => {
    const play = (port: string, heard: ReturnType<typeof cc>[]) => {
        const sent: Sent = new Map();
        return heard.reduce<readonly Control[]>((controls, each) => learn(port, [], controls, sent, each), []);
    };

    it('tells a knob, a button and the three ways an endless knob counts', () => {
        expect(play('Box', [cc(20, 10), cc(20, 14), cc(20, 60)])).toEqual([['knob', '', '20']]);
        expect(play('Box', [cc(21, 127), cc(21, 0), cc(21, 127)])).toEqual([['button', '', '21']]);
        expect(play('Box', [cc(22, 1), cc(22, 1), cc(22, 1), cc(22, 127)])).toEqual([['knob', '', '22r1']]);
        expect(play('Box', [cc(23, 65), cc(23, 65), cc(23, 65), cc(23, 63)])).toEqual([['knob', '', '23r2']]);
    });

    it('takes back a button that stops half way, and grows the keyboard to the keys played', () => {
        expect(play('Box', [cc(20, 0), cc(20, 64)])).toEqual([['knob', '', '20']]);
        expect(play('Box', [note(60), note(96)])).toEqual([['keys', '', 'keys48-96']]);
        expect(play('Box', [note(36, 100, 10)])).toEqual([['pad', '', 'n36@10']]);
        // Drums say how far their hi-hat is closed with each hit: that is no knob, and beside keys it is one.
        expect(play('Box', [cc(4, 90, 10), cc(4, 20, 10)])).toEqual([['wheel', 'Hi-hat', '4']]);
        expect(play('Box', [cc(4, 90), cc(4, 20)])).toEqual([['knob', '', '4']]);
        // The sustain pedal is the node's own.
        expect(play('Box', [cc(64, 127)])).toEqual([]);
    });

    it('puts what an agent drew right by what a hand showed', () => {
        const drawing: Drawing = { name: 'Box One', height: 40, controls: [['button', 'Cutoff', '20', 1, 1, 5, 5], ['fader', 'Vol', '7@1', 7, 1, 5, 20], ['pad', '1', 'n36@10', 20, 1, 5, 5], ['keys', '', 'keys36-96', 1, 25, 98, 14]] };
        const sent: Sent = new Map();
        const hands = [cc(20, 3), cc(20, 60), cc(50, 3), note(36, 90, 10), note(60), note(120)];
        // Heard before it was drawn, a note is a key.
        const learned = hands.reduce<readonly Control[]>((had, each) => touched(undefined, 'Box', had, sent, each, drawing), [['keys', '', 'keys48-72']]);
        const face = faceOf(undefined, 'Box', learned, drawing);
        expect(face.name).toBe('Box One');
        expect(face.controls.slice(0, 4).map(([type, label, source]) => [type, label, source])).toEqual([['knob', 'Cutoff', '20'], ['fader', 'Vol', '7@1'], ['pad', '1', 'n36@10'], ['keys', '', 'keys36-96']]);
        expect(face.controls.slice(4)).toEqual([['knob', '1', '50', 2, 40, 12, 13]]);
        expect(face.guessed).toEqual(new Set(['7@1']));
    });

    it('draws what a hand found below a device that is drawn, and never learns what is drawn', () => {
        const minilab = deviceOf(DEVICES, 'Minilab3 MIDI')!;
        const sent: Sent = new Map();
        expect(touched(minilab, 'Minilab3 MIDI', [], sent, cc(74, 3))).toEqual([]);
        const learned = touched(minilab, 'Minilab3 MIDI', [], sent, cc(50, 3));
        const face = faceOf(minilab, 'Minilab3 MIDI', learned);
        expect(face.height).toBeGreaterThan(minilab.height!);
        expect(controlFor(face.controls, cc(50, 9))).toBe(face.controls.length - 1);
        expect(drawnSize(face).width).toBe(650);
        // What was learned before the drawing knew the other mode goes, and leaves no room behind.
        expect(faceOf(minilab, 'Minilab3 MIDI', [['knob', '', '14'], ['knob', '', '116'], ['button', '', '118']])).toEqual(faceOf(minilab, 'Minilab3 MIDI', []));
    });
});

describe('a step back over a map', () => {
    it('takes back the controls the step changed, and leaves the others with what they turn by now', () => {
        // Knob 1 was given to a cutoff by hand; since then the fader went on to another instrument, and knob 2 was turned.
        const [before, after] = ['k1=74~0.1 k2=71~0.2 f1=82~1', 'k1=74:20..20000x~1000 k1! k2=71~0.2 f1=82~1'];
        const now = 'k1=74:20..20000x~400 k1! k2=71~0.7 f1=82:0..8~3';
        expect(mapBack(now, after, before)).toBe('k1=74~0.1 k2=71~0.7 f1=82:0..8~3');
        expect(mapBack(before, before, after)).toBe(after);
    });

    it('leaves a dial where the hand turned it since it came back by itself, and puts back one the step turned', () => {
        expect(mapBack('f1=82~0.3', 'f1=82:0..8~3', 'f1=82~1')).toBe('f1=82~0.3');
        expect(mapBack('f1=82~0.3', 'f1=82~0.3', 'f1=82~1')).toBe('f1=82~1');
        expect(mapBack('f1=82~1', 'f1=82~1', '')).toBe('');
    });
});
