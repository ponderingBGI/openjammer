/**
 * Learn a device by the hands on it. No device says what it has, but every
 * control says something when it is touched, and what it says tells what it is:
 * a knob goes through values, a button jumps from end to end, an endless knob
 * repeats the same small step. Each touch puts the control on the card, and a
 * later one can correct what it was taken for. Pure: no store, no engine.
 */

import { ownDoes } from './does';
import { controlFor, DRUM_CHANNEL, hears, readSource, sameSource, type Control, type ControlType, type Device, type Drawing, type Heard } from './devices';

/** What a control has sent so far, newest last: enough to tell a knob from a button or a step. */
export type Sent = Map<string, number[]>;

const REMEMBERED = 12;

/** Names of devices that are pads: their notes are pads, not a keyboard's keys. */
const PADS = /pad|mpd|lpd|maschine|beat|drum|grid|push/i;

/** How an endless knob counts, by what it sent, or 0 for a control that says where it is. */
function stepsOf(sent: readonly number[]): 0 | 1 | 2 | 3 {
    // A knob that says where it is sends only what is new; a step comes again and again.
    const again = sent.some((value, i) => i > 1 && value === sent[i - 1] && value === sent[i - 2]);
    if (!again || sent.length < 3) return 0;
    const within = (...ranges: Array<[number, number]>) => sent.every((v) => ranges.some(([low, high]) => v >= low && v <= high));
    if (within([1, 8], [120, 127]) && sent.some((v) => v !== 127)) return 1;
    if (within([57, 63], [65, 72]) && sent.some((v) => v < 64)) return 2;
    if (within([1, 8], [65, 72])) return sent.some((v) => v < 9) ? 3 : 2;
    return 0;
}

const put = (controls: readonly Control[], at: number, control: Control) => controls.map((was, i) => (i === at ? control : was));

/** What a controller is, by what it sent. */
function typeOf(sent: readonly number[]): ControlType {
    return sent.every((value) => value === 0 || value === 127) ? 'button' : 'knob';
}

/**
 * Take in a message: the controls with the one it came from added or put
 * right, or the same list when it says nothing new. `known` are the controls
 * someone drew or listed for the device; what they are is not guessed again.
 */
export function learn(port: string, known: readonly Control[], learned: readonly Control[], sent: Sent, heard: Heard): readonly Control[] {
    if (heard.what === 'cc' && heard.number === 64) return learned;
    if (known.length && controlFor(known, heard) >= 0) return learned;
    if (heard.what === 'bend') return controlFor(learned, heard) >= 0 ? learned : [...learned, ['wheel', 'Pitch', 'bend']];
    if (heard.what === 'note') {
        const pad = heard.channel === 10 || PADS.test(port);
        if (pad) return controlFor(learned.filter(([type]) => type !== 'keys'), heard) >= 0 ? learned : [...learned, ['pad', '', `n${heard.number}${heard.channel === 10 ? '@10' : ''}`]];
        // Keys an octave button moved past the drawn ones are still that keyboard.
        if (known.some(([type]) => type === 'keys')) return learned;
        const at = learned.findIndex(([type]) => type === 'keys');
        const keys = at < 0 ? null : readSource(learned[at]![2]);
        const low = Math.min(keys?.number ?? 48, Math.floor(heard.number / 12) * 12);
        const high = Math.max(keys?.to ?? 72, Math.ceil(heard.number / 12) * 12);
        if (keys && low === keys.number && high === keys.to) return learned;
        const grown: Control = ['keys', '', `keys${low}-${Math.min(127, high)}`];
        return at < 0 ? [...learned, grown] : put(learned, at, grown);
    }
    const said = sent.get(`${heard.number}@${heard.channel}`) ?? [];
    said.push(heard.raw);
    if (said.length > REMEMBERED) said.shift();
    sent.set(`${heard.number}@${heard.channel}`, said);
    const at = learned.findIndex(([, , source]) => {
        const read = readSource(source);
        return read?.what === 'cc' && read.number === heard.number;
    });
    // Neither is a dial that a hand left somewhere: electronic drums say with every hit how far their hi-hat is closed.
    const moves = heard.number === 1 ? 'Mod' : heard.number === 4 && heard.channel === DRUM_CHANNEL ? 'Hi-hat' : null;
    if (moves) return at >= 0 ? learned : [...learned, ['wheel', moves, String(heard.number)]];
    const steps = stepsOf(said);
    const had = learned[at];
    // A knob stays a knob: only a button is taken back, when it stops half way.
    const type = steps || had?.[0] === 'knob' ? 'knob' : had && had[0] !== 'button' ? had[0] : typeOf(said);
    const kept = had ? readSource(had[2])!.steps : 0;
    const source = `${heard.number}${steps || kept ? `r${steps || kept}` : ''}`;
    if (had && had[0] === type && had[2] === source) return learned;
    const now: Control = [type, had?.[1] ?? '', source];
    return at < 0 ? [...learned, now] : put(learned, at, now);
}

/** A row of controls of one type on a card nobody drew: how many side by side, and how tall. */
const ROWS: ReadonlyArray<{ type: ControlType; across: number; height: number }> = [
    { type: 'knob', across: 8, height: 13 },
    { type: 'fader', across: 8, height: 26 },
    { type: 'button', across: 8, height: 7 },
    { type: 'pad', across: 8, height: 12 },
];

/** Lay controls out from `top` down: wheels at the left, then each type in rows, the keyboard along the bottom. */
function layOut(controls: readonly Control[], top: number): { controls: Control[]; height: number } {
    const wheels = controls.filter(([type]) => type === 'wheel');
    const left = wheels.length * 7;
    const placed: Control[] = [];
    let y = top;
    for (const { type, across, height } of ROWS) {
        const own = controls.filter((control) => control[0] === type);
        const width = Math.min((96 - left) / across, 12);
        for (const [i, [, label, source]] of own.entries()) placed.push([type, label || String(i + 1), source, 2 + left + (i % across) * width, y + Math.floor(i / across) * height, width, height]);
        y += Math.ceil(own.length / across) * height + (own.length ? 2 : 0);
    }
    if (wheels.length) y = Math.max(y, top + 26);
    for (const [i, [type, label, source]] of wheels.entries()) placed.push([type, label, source, 2 + i * 7, top, 5.5, y - top - 2]);
    const keys = controls.find(([type]) => type === 'keys');
    if (keys) placed.push(['keys', keys[1], keys[2], 2, y, 96, 17]);
    return { controls: placed, height: y + (keys ? 19 : 0) };
}

/** The smallest a control is drawn, in pixels: a device with small ones is a wider card. */
const LEAST = 17;
const WIDTHS = [272, 520] as const;

/** How big a device is drawn on its card, in pixels. */
export function drawnSize({ controls, height, width: own }: Face): { width: number; height: number } {
    if (own) return { width: own, height: Math.round((own * height) / 100) };
    const least = Math.min(100, ...controls.filter(([type]) => type !== 'keys' && type !== 'wheel').map((c) => Math.min(c[5] ?? 100, c[6] ?? 100)));
    const keys = controls.find(([type]) => type === 'keys');
    const span = keys ? readSource(keys[2])! : null;
    const width = Math.round(Math.min(WIDTHS[1], Math.max(WIDTHS[0], (LEAST / least) * 100, span ? (span.to - span.number) * 9 : 0)));
    return { width, height: Math.round((width * height) / 100) };
}

/** A device as its card draws it: with places for all it has, those a hand found on a drawn one below the drawing. */
export interface Face {
    name: string;
    height: number;
    screen?: Device['screen'];
    outline?: string;
    sticks?: Device['sticks'];
    look?: Device['look'];
    width?: number;
    /** What its own transport presses (`does.ts`). */
    does?: string;
    controls: Control[];
    /** What the controls send that an agent drew and no hand has touched yet: they may not be so. */
    guessed?: ReadonlySet<string>;
}

const isKeys = ([type]: Control) => type === 'keys';

/**
 * What an agent drew of a device, put right by what hands showed of it: what a
 * control sends is as it was heard, and one that goes through values is no
 * button. A control found and not drawn is below the drawing.
 */
function drawnFace(drawing: Drawing, learned: readonly Control[]): Face {
    const guessed = new Set<string>();
    const left = new Set(learned);
    const controls = drawing.controls.map((control): Control => {
        const [type, label, source, ...place] = control;
        const found = learned.find((one) => (type === 'keys' ? isKeys(one) : sameSource(one[2], source)));
        if (!found) {
            guessed.add(source);
            return control;
        }
        left.delete(found);
        if (type === 'keys') return control;
        const turns = found[0] === 'knob' && (type === 'button' || type === 'pad');
        return [turns ? 'knob' : type, label || found[1], found[2], ...place] as Control;
    });
    // Notes heard before it was drawn were taken for a keyboard's: a drawing with pads or keys knows better.
    const notes = controls.some(([, , source]) => ['note', 'keys'].includes(readSource(source)?.what ?? ''));
    const below = layOut([...left].filter((control) => !(notes && isKeys(control))), drawing.height);
    return { name: drawing.name, height: below.controls.length ? below.height : drawing.height, controls: [...controls, ...below.controls], guessed };
}

/**
 * The face of a device: the library's drawing with what was learned below it.
 * One the library lists but nobody drew shows the controls touched so far, by
 * the names and types the list gives, until an agent draws it.
 */
export function faceOf(device: Device | undefined, name: string, learned: readonly Control[], drawing?: Drawing | null): Face {
    if (device?.height === undefined) {
        if (drawing) return drawnFace(drawing, learned);
        const { controls, height } = layOut(learned, 3);
        return { name: device?.name ?? name, height, does: ownDoes(device?.id), controls };
    }
    const { screen, outline, sticks, look, width } = device;
    const drawn = { name: device.name, height: device.height, screen, outline, sticks, look, width, does: ownDoes(device.id), controls: device.controls };
    // What was learned before the drawing knew it is not shown twice.
    const more = learned.filter(([, , source]) => ![...device.controls.map((control) => control[2]), ...device.besides ?? []].some((known) => sameSource(known, source)));
    if (!more.length) return drawn;
    const below = layOut(more, device.height);
    return { ...drawn, height: below.height, controls: [...device.controls, ...below.controls] };
}

/** What a touch teaches about a device, listed or not: a listed control keeps its name and type. */
export function touched(device: Device | undefined, port: string, learned: readonly Control[], sent: Sent, heard: Heard, drawing?: Drawing | null): readonly Control[] {
    if (device?.besides?.some((source) => hears(readSource(source)!, heard))) return learned;
    if (drawing && device?.height === undefined && heard.what === 'note') {
        // Whether a note is a pad or a key says the drawing; what a controller is, only its messages do.
        const control = drawing.controls[controlFor(drawing.controls, heard)];
        if (!control && drawing.controls.some(isKeys)) return learned;
        if (control) return learned.some((one) => one[2] === control[2]) ? learned : [...learned.filter((one) => !(isKeys(control) && isKeys(one))), control.slice(0, 3) as unknown as Control];
    }
    if (!device || device.height !== undefined) return learn(port, device?.controls ?? [], learned, sent, heard);
    const at = controlFor(device.controls, heard);
    if (at < 0) return learn(port, [], learned, sent, heard);
    const [type, label, source] = device.controls[at]!;
    return learned.some((control) => control[2] === source) ? learned : [...learned, [type, label, source]];
}
