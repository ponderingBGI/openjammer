/**
 * What a MIDI device looks like: which knobs, faders, pads and buttons it has,
 * where they are and what each sends. A device the library knows
 * (`library.json`) is drawn as it is; any other is drawn from the controls a
 * hand has touched (`learn.ts`). Pure: no store, no engine.
 */

export type ControlType = 'knob' | 'fader' | 'pad' | 'button' | 'keys' | 'wheel';

/**
 * A control: what it is, the words on it, what it sends (`source`, as an entry
 * of a `midi.in`'s `map` says it after the `=`: `74`, `n36@10`, `74r2`,
 * `bend`; `82|14` for one that sends another number in the device's other
 * mode; `keys48-72` for a keyboard), and where it is on the device, in
 * hundredths of its width, once someone drew it.
 */
export type Control = [type: ControlType, label: string, source: string, x?: number, y?: number, w?: number, h?: number];

export interface Device {
    id: string;
    name: string;
    /** Patterns a port's name matches when it is this device. */
    ports: string[];
    /** Of a device's several ports: the ones to play from, and never. */
    prefer?: string[];
    avoid?: string[];
    /** The height of its face in hundredths of its width; none when nobody drew it. */
    height?: number;
    /** Where its screen is: drawn, for the eye to know it by. */
    screen?: [x: number, y: number, w: number, h: number];
    /** What the device is cut from, as a path in the same hundredths: for one that is no box. */
    outline?: string;
    /** Sticks, each by what it sends across and up: drawn as one that stands in the middle until it is moved. */
    sticks?: Array<[across: string, up: string]>;
    /** One that looks like itself, down to its colours (`LOOKS` in `DeviceFace.tsx`), and how wide it is drawn, in pixels. */
    look?: DeviceLook;
    width?: number;
    /** What else it sends that is no control of its own: a click, a pad's second job. It is not learned. */
    besides?: string[];
    /** What is printed beside those of them that have a name, by what each sends. */
    printed?: Readonly<Record<string, string>>;
    controls: Control[];
}

/** The devices drawn as they are, each with a picture of its own (`src/components/Nodes/looks`). */
export type DeviceLook = 'minilab3';

/** A device as an agent drew it, from its name and what a hand showed of it: a good guess, and no more. */
export type Drawing = Required<Pick<Device, 'name' | 'height' | 'controls'>>;

const WORDS: Readonly<Record<ControlType, string>> = { knob: 'Knob', fader: 'Fader', pad: 'Pad', button: 'Button', wheel: 'Wheel', keys: 'Keys' };

export const isControlType = (type: string): type is ControlType => Object.hasOwn(WORDS, type);

/** What to call a control: its number on the device says little alone, its own name says it all. */
export function controlName([type, label]: Control): string {
    return /^\w?\d*$/.test(label) ? `${WORDS[type]} ${label}`.trim() : label;
}

/** Words that name a port no one plays from: one of a driver, or a controller's for a program. The engine has the same (`core/oj-notes`). */
const NOT_PLAYED = /^(thru|through|din|mcu|hui|alv|daw|ctrl|midiin[2-9])$/i;

const notPlayed = (port: string) => port.split(/[^a-z0-9]/i).filter((word) => NOT_PLAYED.test(word)).length;

/**
 * The parts of a port's name that say what device it is. Linux says
 * `<client>:<port> 20:0`, Windows `2- <name>`; the numbers change with each plugging in.
 */
export function namesIn(port: string): { whole: string; client: string; own: string } {
    const whole = port.replace(/\s+\d+:\d+$/, '').replace(/^\d+- /, '').trim();
    const at = whole.indexOf(':');
    return at < 0 ? { whole, client: whole, own: whole } : { whole, client: whole.slice(0, at).trim(), own: whole.slice(at + 1).trim() };
}

/**
 * The name a node keeps to hear a port by: the same on every computer where it
 * can be, so a song opened on another one still finds the device.
 */
export function keptName(port: string): string {
    const { whole, client, own } = namesIn(port);
    const first = client.split(/\s+/)[0]!.toLowerCase();
    return first && own.toLowerCase().includes(first) ? own : whole;
}

/** Whether a port is of the device a `midi.in` names `want`: the whole name or a part of it, case aside. */
export function nameMatches(want: string, port: string): boolean {
    const part = want.trim().toLowerCase();
    return part !== '' && port.trim().toLowerCase().includes(part);
}

/**
 * The port a `midi.in` whose `name` is `want` hears, as the engine takes it
 * (`named`): the one of that name, else of those that hold it the one that is
 * played from.
 */
export function portNamed(want: string, ports: readonly string[]): string | undefined {
    const whole = want.trim().toLowerCase();
    const some = ports.filter((port) => nameMatches(want, port));
    return some.find((port) => port.toLowerCase() === whole)
        ?? some.reduce<string | undefined>((best, port) => best !== undefined && notPlayed(best) <= notPlayed(port) ? best : port, undefined);
}

/** What to call a port that no device of the library matches. */
export function shownName(port: string): string {
    const { client, own } = namesIn(port);
    const name = own.toLowerCase().includes(client.toLowerCase()) ? own : client;
    return name.replace(/(\s+(midi|port|in|input|out|output|\d))+$/i, '').trim() || name;
}

const matches = (patterns: readonly string[] | undefined, text: string) => patterns?.some((p) => new RegExp(p, 'i').test(text)) ?? false;

/** The library's device a port is, or a name a node keeps. A drawn one wins over one nobody drew. */
export function deviceOf(library: readonly Device[], port: string): Device | undefined {
    const { whole, client, own } = namesIn(port);
    const found = library.filter((device) => [whole, client, own].some((name) => matches(device.ports, name)));
    return found.find((device) => device.height !== undefined) ?? found[0];
}

/**
 * Of ports that are there, the ones to play from: one of each device the
 * library knows, and any other that is not a driver's own.
 */
export function playedPorts(library: readonly Device[], ports: readonly string[]): string[] {
    const played: string[] = [];
    const best = new Map<Device, { port: string; score: number }>();
    for (const port of ports) {
        const device = deviceOf(library, port);
        const { own } = namesIn(port);
        if (!device) {
            if (!notPlayed(own)) played.push(port);
            continue;
        }
        // The device's own name can hold the word it avoids (a "DIN" box): what is left of the port's says which port.
        const score = (matches(device.avoid, own) ? 0 : 2) + (matches(device.prefer, own) ? 1 : 0);
        const had = best.get(device);
        if (score >= 2 && (!had || score > had.score)) best.set(device, { port, score });
    }
    return [...played, ...[...best.values()].map(({ port }) => port)];
}

/** What a source hears, for {@link hears}. */
export interface Source {
    what: 'cc' | 'note' | 'bend' | 'keys';
    number: number;
    /** The other number the same control sends, or the same one again. */
    or: number;
    to: number;
    channel: number;
    steps: number;
}

/** Read a control's source, or the part of a map entry that says it. */
export function readSource(source: string): Source | null {
    const keys = /^keys(\d+)-(\d+)$/.exec(source);
    if (keys) return { what: 'keys', number: Number(keys[1]), or: Number(keys[1]), to: Number(keys[2]), channel: 0, steps: 0 };
    const found = /^(?:(n?)(\d{1,3})(?:\|(\d{1,3}))?|bend)(?:@(\d{1,2}))?(?:r([123]))?$/.exec(source);
    if (!found) return null;
    const number = Number(found[2] ?? 0);
    const or = Number(found[3] ?? number);
    const channel = Number(found[4] ?? 0);
    if (number > 127 || or > 127 || channel > 16) return null;
    return { what: found[2] === undefined ? 'bend' : found[1] ? 'note' : 'cc', number, or, to: number, channel, steps: Number(found[5] ?? 0) };
}

/** Whether two sources are one control: a number they share says so; a channel only one of them says tells them apart no more than a player does. */
export function sameSource(a: string, b: string): boolean {
    if (a === b) return true;
    const [one, two] = [readSource(a), readSource(b)];
    return one !== null && two !== null && one.what === two.what && one.what !== 'keys' && [one.number, one.or].some((number) => number === two.number || number === two.or) && (!one.channel || !two.channel || one.channel === two.channel);
}

/** The channel drum pads send on. */
export const DRUM_CHANNEL = 10;

/** Whether a device has pads that play drums, whatever its keys play. */
export const hasDrumPads = (controls: readonly Control[]): boolean => controls.some(([type, , source]) => type === 'pad' && readSource(source)?.channel === DRUM_CHANNEL);

/** Whether a device is electronic drums, as far as it is known: it has drum pads and no keys. */
export const isDrums = (controls: readonly Control[]): boolean => hasDrumPads(controls) && !controls.some(([type]) => type === 'keys');

/** A message a device sent, read. `value` is 0 to 1; `raw` the byte it came as. */
export interface Heard {
    what: 'cc' | 'note' | 'bend';
    number: number;
    channel: number;
    value: number;
    raw: number;
}

/** Read the bytes of a note, a controller or a pitch bend; anything else is nothing a hand did. */
export function readMessage(bytes: ArrayLike<number>): Heard | null {
    const [status, a, b] = [bytes[0]!, bytes[1]!, bytes[2]!];
    if (bytes.length < 3) return null;
    const channel = (status & 0x0f) + 1;
    switch (status & 0xf0) {
        case 0x80: return { what: 'note', number: a, channel, value: 0, raw: 0 };
        case 0x90: return { what: 'note', number: a, channel, value: b / 127, raw: b };
        // From 120 on a controller is an order to the synth, not a control.
        case 0xb0: return a < 120 ? { what: 'cc', number: a, channel, value: b / 127, raw: b } : null;
        case 0xe0: return { what: 'bend', number: 0, channel, value: (a + b * 128) / 16383, raw: b };
        default: return null;
    }
}

/** Whether a source is what sent a message. */
export function hears(source: Source, heard: Heard): boolean {
    if (source.channel && source.channel !== heard.channel) return false;
    if (source.what === 'keys') return heard.what === 'note' && heard.number >= source.number && heard.number <= source.to;
    return source.what === heard.what && (source.what === 'bend' || source.number === heard.number || source.or === heard.number);
}

/** The control that sent a message: one by name before the keyboard, whose keys may share a pad's note. */
export function controlFor(controls: readonly Control[], heard: Heard): number {
    let keys = -1;
    for (const [i, control] of controls.entries()) {
        const source = readSource(control[2]);
        if (!source || !hears(source, heard)) continue;
        if (source.what !== 'keys') return i;
        if (keys < 0) keys = i;
    }
    return keys;
}
