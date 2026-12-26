/**
 * The lights of a device: which of its controls have one, and how each is told
 * its colour. One more device is one more entry here, and in the engine a shape
 * of its messages (`core/oj/src/pads.rs`), which sends nothing it does not know.
 */

import { DRUM_CHANNEL, type Source } from './devices';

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

const LIGHTS: Readonly<Record<string, DeviceLights>> = { 'arturia-minilab3': MINILAB_3 };

export const lightsOf = (device: string | undefined): DeviceLights | undefined => (device ? LIGHTS[device] : undefined);

/** The lights of `all` that a source is: a pad has another number in its other bank. */
export function lightsAt({ all }: DeviceLights, { what, number, or, channel }: Source): string[] {
    if (what !== 'note' && what !== 'cc') return [];
    if (what === 'note' && channel && channel !== DRUM_CHANNEL) return [];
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
