/**
 * The lights of a device: which of its controls have one, and how each is told
 * its colour. One more device is one more entry here, and in the engine a shape
 * of its messages (`core/oj/src/pads.rs`), which sends nothing it does not know.
 */

import { DRUM_CHANNEL, type Source } from './devices';
import { AKAI, NOVATION, TWISTER } from './palettes';

/** Red, green and blue as a screen has them, 0 to 1 each. */
export type Rgb = readonly [red: number, green: number, blue: number];

export interface DeviceLights {
    /** Said once before the first light, and once after the last. */
    hello?: string;
    bye?: string;
    /** The lights there are, by the control: `n36`, or `105` for a controller. */
    all: readonly string[];
    /** The message that gives a control of `all` a colour, in hex. */
    say: (control: string, colour: Rgb) => string;
    /** The lights around its knobs, by what the knob sends: `share` is how far it is turned, 0 to 1. */
    rings?: { all: readonly string[]; say: (control: string, share: number) => string };
    /** The channels its controls send on, where one number is another control on another one. */
    channels?: readonly number[];
    /** It lights a control itself while that is held, and is dark there afterwards. */
    wipes?: true;
    /** It forgets what it was told as the player puts it into another way of working, and says nothing of it. */
    again?: true;
    /** Which of the devices of that name have them. */
    only?: RegExp;
}

const hex = (bytes: readonly number[]) => bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** A light is far brighter in its middle than a screen: what is half as bright on one is an eighth of it on the other. */
const led = (channel: number) => Math.round(127 * Math.min(1, Math.max(0, channel)) ** 2.6);

const ARTURIA = [0xf0, 0x00, 0x20, 0x6b, 0x7f, 0x42, 0x02];

/** The pads of both banks, and with Shift the pads 4 to 8 as Loop, Stop, Play, Record and Tap. As Ableton Live's own script for it says them. */
const MINILAB_3: DeviceLights = (() => {
    const at = new Map<string, number>([
        ...Array.from({ length: 8 }, (_, i) => [`n${36 + i}`, 52 + i] as const),
        ...Array.from({ length: 8 }, (_, i) => [`n${44 + i}`, 68 + i] as const),
        ...Array.from({ length: 5 }, (_, i) => [String(105 + i), 87 + i] as const),
    ]);
    return {
        hello: hex([...ARTURIA, 0x00, 0x40, 0x6a, 0x21, 0xf7]),
        bye: hex([...ARTURIA, 0x00, 0x40, 0x6a, 0x20, 0xf7]),
        all: [...at.keys()],
        say: (control, colour) => hex([...ARTURIA, 0x02, 0x16, at.get(control)!, ...colour.map(led), 0xf7]),
    };
})();

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const notes = (...numbers: readonly number[]) => numbers.map((n) => `n${n}`);
const numbers = (...all: readonly number[]) => all.map(String);
const numberOf = (control: string) => Number(control.replace('n', ''));
/** A note or a controller to a control as it sends one itself. */
const tell = (control: string, value: number, channel = 1) => hex([(control.startsWith('n') ? 0x90 : 0xb0) + channel - 1, numberOf(control), value]);
/** Whether a light that is on or off is on for a colour: what rests is dark, so that what is on stands out. */
const isOn = (colour: Rgb) => Math.max(...colour) > 0.6;

/** The number whose colour is the nearest to one, of 128 that a device has. What rests is a dark one of the same hue. */
function nearest(palette: string): (colour: Rgb) => number {
    const all = range(0, 127).map((i) => [0, 2, 4].map((at) => parseInt(palette.slice(6 * i + at, 6 * i + at + 2), 16) / 255));
    const known = new Map<string, number>();
    return (colour) => {
        const key = colour.map((channel) => Math.round(channel * 32)).join();
        const before = known.get(key);
        if (before !== undefined) return before;
        // Green is seen best, blue least.
        const far = all.map(([red, green, blue]) => 3 * (red! - colour[0]) ** 2 + 4 * (green! - colour[1]) ** 2 + 2 * (blue! - colour[2]) ** 2);
        const found = Math.max(...colour) < 0.05 ? 0 : far.indexOf(Math.min(...far.slice(1)), 1);
        known.set(key, found);
        return found;
    };
}

const novation = nearest(NOVATION);
const akai = nearest(AKAI);
const twister = nearest(TWISTER);
const LAUNCHPAD = [0xf0, 0x00, 0x20, 0x29, 0x02];
const GRID = range(1, 8).flatMap((row) => range(1, 8).map((column) => 10 * row + column));
const SIDE = range(1, 8).map((row) => 10 * row + 9);

/** The first Launchpad and the Launchpad S and Mini: a red and a green lamp in each, four steps of both. */
const RED_GREEN: DeviceLights = {
    all: [...notes(...range(0, 7).flatMap((row) => range(0, 8).map((column) => 16 * row + column))), ...numbers(...range(104, 111))],
    say: (control, [red, green, blue]) => {
        // It has no blue: what is blue is seen as well as the others.
        const step = (channel: number) => Math.min(3, Math.round(3 * Math.max(channel, blue * 0.6)));
        return tell(control, 16 * step(green) + step(red) + 12);
    },
};

/**
 * Devices as their makers' own documents have them, or a script somebody
 * plays with. None of these puts a device into a way of working it was not in
 * where that would change what its controls send: one that has to be in one
 * for its lights is lit once the player has it there, for it is told again.
 */
const LIGHTS: Readonly<Record<string, DeviceLights>> = {
    'arturia-minilab3': MINILAB_3,
    // Lit in its Custom mode 3, whose pads are what the library has.
    'novation-launchpad-mini-mk3': { all: notes(...range(36, 99)), say: (control, colour) => tell(control, novation(colour)), again: true, only: /mk\s*3/i },
    // Lit in its Programmer mode, likewise.
    'novation-launchpad-pro-mk3': {
        all: [...notes(...GRID), ...numbers(...SIDE, ...range(1, 8), ...range(1, 8).map((row) => 10 * row), ...range(91, 98), ...range(101, 108))],
        say: (control, colour) => hex([...LAUNCHPAD, 0x0e, 0x03, 0x03, numberOf(control), ...colour.map(led), 0xf7]),
        again: true,
    },
    'novation-launchpad-mk2': {
        all: [...notes(...GRID, ...SIDE), ...numbers(...range(104, 111))],
        say: (control, colour) => hex([...LAUNCHPAD, 0x18, 0x0b, numberOf(control), ...colour.map((channel) => led(channel) >> 1), 0xf7]),
        again: true,
    },
    'novation-launchpad': RED_GREEN,
    'akai-apc-mini-mk2': {
        all: notes(...range(0, 63), ...range(100, 107), ...range(112, 119)),
        say: (control, colour) => {
            const pad = numberOf(control);
            if (pad > 63) return tell(control, isOn(colour) ? 1 : 0);
            const parts = colour.map((channel) => led(channel) * 2);
            return hex([0xf0, 0x47, 0x7f, 0x4f, 0x24, 0x00, 0x08, pad, pad, ...parts.flatMap((part) => [part >> 7, part & 0x7f]), 0xf7]);
        },
    },
    'akai-apc-mini': {
        all: notes(...range(0, 71), ...range(82, 89)),
        say: (control, colour) => {
            const [red, green] = colour;
            if (!isOn(colour)) return tell(control, 0);
            if (numberOf(control) > 63) return tell(control, 1);
            return tell(control, red > 2 * green ? 3 : green > 2 * red ? 1 : 5);
        },
    },
    'akai-apc40-mk2': {
        all: notes(...range(0, 39), ...range(82, 86), ...range(58, 65), ...range(87, 91), 93, 102),
        say: (control, colour) => (/^n(\d|[123]\d|8[2-6])$/.test(control) ? tell(control, akai(colour)) : tell(control, isOn(colour) ? 1 : 0)),
        rings: { all: numbers(...range(16, 23), ...range(48, 55)), say: (control, share) => tell(control, Math.round(share * 127)) },
        wipes: true,
    },
    'akai-midimix': { all: notes(...range(1, 26)), say: (control, colour) => tell(control, isOn(colour) ? 127 : 0) },
    // The light under a knob is the knob's and its switch's: they send the same number on two channels.
    'djtechtools-midi-fighter-twister': {
        all: numbers(...range(0, 63)),
        channels: [1, 2],
        say: (control, colour) => {
            const most = Math.max(...colour);
            return `${tell(control, most ? Math.max(1, Math.min(126, twister(at(colour, 1 / most)))) : 0, 2)} ${tell(control, 17 + Math.round(30 * most), 3)}`;
        },
        rings: { all: numbers(...range(0, 63)), say: (control, share) => tell(control, Math.round(share * 127)) },
        // As it was, in its own colours.
        bye: numbers(...range(0, 63)).map((control) => `${tell(control, 0, 2)} ${tell(control, 47, 3)}`).join(' '),
        wipes: true,
    },
    // Its lamps have other numbers than its buttons send, and are on the channel it sends on.
    'behringer-x-touch-mini': {
        all: notes(...range(8, 23)),
        say: (control, colour) => tell(`n${numberOf(control) - 8}`, isOn(colour) ? 1 : 0, 11),
        rings: { all: numbers(...range(1, 8)), say: (control, share) => tell(String(numberOf(control) + 8), 1 + Math.round(share * 12), 11) },
        wipes: true,
    },
    // Its lights are a program's once it says so, and its controls send what they did.
    'korg-nanokontrol2': {
        hello: 'f0424000011300000001f7',
        bye: 'f0424000011300000000f7',
        all: numbers(...range(32, 39), ...range(48, 55), ...range(64, 71), ...range(41, 46)),
        say: (control, colour) => tell(control, isOn(colour) ? 127 : 0, 16),
    },
    'm-vave-smc-mixer': { all: notes(...range(0, 31), ...range(91, 95)), say: (control, colour) => tell(control, isOn(colour) ? 127 : 0) },
};

/** The lights of a device, by what the library calls it and the port it is at. */
export function lightsOf(device: string | undefined, port = ''): DeviceLights | undefined {
    const found = device ? LIGHTS[device] : undefined;
    return found?.only && !found.only.test(port) ? undefined : found;
}

/** The lights of `all` that a source is: a pad has another number in its other bank. */
export function lightsAt({ all, channels }: Pick<DeviceLights, 'all' | 'channels'>, { what, number, or, channel }: Source): string[] {
    if (what !== 'note' && what !== 'cc') return [];
    if (channel && (channels ? !channels.includes(channel) : what === 'note' && channel !== DRUM_CHANNEL)) return [];
    return [...new Set([number, or])].map((n) => `${what === 'note' ? 'n' : ''}${n}`).filter((control) => all.includes(control));
}

/** A colour of the screen as a light has to be to look like it: what is pale there is white here. */
export function vivid([red, green, blue]: Rgb): Rgb {
    const [least, most] = [Math.min(red, green, blue), Math.max(red, green, blue)];
    if (most === 0) return [0, 0, 0];
    // A grey stays one.
    const grey = (most - least) / most < 0.12 ? 0 : least * 0.75;
    return [red, green, blue].map((channel) => (channel - grey) / (most - grey)) as unknown as Rgb;
}

/** So much of a colour: 0 is off, 1 all of it. */
export const at = ([red, green, blue]: Rgb, share: number): Rgb => [red * share, green * share, blue * share];

/** From one colour to another. */
export const between = (from: Rgb, to: Rgb, share: number): Rgb => from.map((channel, i) => channel + (to[i]! - channel) * share) as unknown as Rgb;

export const rgbOf = (colour: string): Rgb => [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16) / 255) as unknown as Rgb;
