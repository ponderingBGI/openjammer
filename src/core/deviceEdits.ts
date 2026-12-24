/**
 * The edits a MIDI device makes to the patch, as lines for the engine: where a
 * device goes when it is plugged in, what it plays, and which map makes a
 * control fit the input it is wired to. Pure: no store, no session.
 */

import { PEDAL, readDoes, writeDoes } from '../midi/does';
import { entryFor, isMappedOutput, joined, mapBack, outputsOf, outputWithoutMap, readMap, writeMap, type Entry } from '../midi/controls';
import { controlName, hasDrumPads, isDrums, nameMatches, portNamed, readSource, sameSource, type Control, type ControlType } from '../midi/devices';
import { drawnSize, type Face } from '../midi/learn';
import { backstage, throughTrack, TRACK_KIND, TRANSPORT_KIND } from './backstage';
import { inputNameFor } from './cables';
import { faceForKind } from './faces';
import { padLines } from './drumPads';
import { flips } from './flips';
import { dialOf, holdOf, isHands, jointsOf, patchAfter, tidyLines, wiresInto } from './joins';
import { ROW_OUTPUTS } from './keysModes';
import { DRAWBARS, PADS } from './kindPorts';
import { folded, panelDraws, pictured, PLAYED_BY_HAND } from './liveFaces';
import { heardThrough } from './master';
import { isSwitch } from './passes';
import { playedByHand } from './playedByHand';
import { DRUM_KIT } from './recorded';
import { addNodeLines, connectLines, freeId, moveLines, nodeSize, numberOf, positionOf, type CoreModel, type CoreOverlay } from './projection';
import { applyOp, cloneDoc, formatNumber, parseConst, parseOp, quoteText, splitRef, type CoreDoc, type Kind, type KindPort } from './protocol';

const MIDI = 'midi.in';
const KEYS = 'keys.in';
/** What a control most likely was, by the output it has. */
const TYPES: Readonly<Record<string, ControlType>> = { k: 'knob', f: 'fader', p: 'pad', b: 'button' };

/** The text an input of a node holds, or `''`. */
export function textOf(model: Pick<CoreModel, 'patch'>, id: string, port: string): string {
    const written = model.patch.nodes.get(id)?.sets.get(port);
    if (!written) return '';
    try {
        const value = parseConst(written);
        return value.type === 'text' ? value.value : '';
    } catch {
        return '';
    }
}

/** How deep groups inside groups are looked into for a `midi.in`. */
const MOST_DEPTH = 8;

/** Every `midi.in` of the patch, inside the groups that are read too, by store id. */
export function midiNodes({ patch, insides }: { patch: CoreDoc; insides: ReadonlyMap<string, { patch: CoreDoc }> }): Array<{ id: string; name: string; map: string; does: string | null; any: boolean }> {
    const found: Array<{ id: string; name: string; map: string; does: string | null; any: boolean }> = [];
    const look = (doc: CoreDoc, prefix: string, depth: number) => {
        for (const [local, node] of doc.nodes) {
            if (node.kind === MIDI) {
                const model = { patch: doc };
                const name = textOf(model, local, 'name');
                found.push({ id: `${prefix}${local}`, name, map: textOf(model, local, 'map'), does: node.sets.has('does') ? textOf(model, local, 'does') : null, any: name === '' && !node.sets.has('device') });
            }
            const inside = depth < MOST_DEPTH ? insides.get(node.kind) : undefined;
            if (inside) look(inside.patch, `${prefix}${local}/`, depth + 1);
        }
    };
    look(patch, '', 0);
    return found;
}

/** An instrument's level goes up to this (12 dB over what it was made for). */
const LOUDEST = 4;

const reads = (model: CoreModel, from: string, but?: string) => [...model.patch.wires].some(([to, source]) => source === from && to !== but);

/**
 * What an input is to a control that turns it: its range, and what it holds now.
 * A fader pushed all the way up leaves an instrument as loud as it was made,
 * never the four times that a hand on its card may ask for: on a stage that is
 * a shock.
 */
function turnedOf(model: CoreModel, id: string, port: KindPort) {
    if (port.type !== 'number' || port.flow !== 'value') return { name: port.name, now: 0 };
    const range = faceForKind(model.patch.nodes.get(id)?.kind ?? '')?.bind.find((binding) => binding.port === port.name)?.range;
    const now = numberOf(model, undefined, id, port.name);
    const made = port.name === 'level' && Number(port.default) === 1 && (port.max ?? 0) >= LOUDEST && now <= 1;
    return { name: port.name, flips: flips(port), min: range?.[0] ?? port.min, max: made ? 1 : range?.[1] ?? port.max, now };
}

/**
 * The output to wire, and the line that writes the map it needs, for a cable
 * from an output of a `midi.in` to an input: the range the input takes goes
 * into the map with the cable, so a knob sweeps a cutoff with nothing between.
 */
export function controlWire(model: CoreModel, controls: readonly Control[], first: number, from: string, to: string): { from: string; lines: string[] } {
    const [source, output] = splitRef(from);
    const [target, input] = splitRef(to);
    const same = { from, lines: [] };
    if (model.patch.nodes.get(source)?.kind !== MIDI) return same;
    const port = model.kinds.get(model.patch.nodes.get(target)?.kind ?? '')?.in.find((p) => p.name === input);
    if (!port) return same;
    const map = readMap(textOf(model, source, 'map'));
    const fit = joined({ controls, map, output, first, input: turnedOf(model, target, port), read: (other) => reads(model, `${source}.${other}`, holdOf(model.patch, to)) });
    if (!fit) return same;
    const written = writeMap(fit.map);
    return { from: `${source}.${fit.output}`, lines: written === writeMap(map) ? [] : [`set ${source}.map ${quoteText(written)}`] };
}

/** The dials of an instrument a new device's knobs and faders take: the ones on its card's face or in its picture, each with a range. */
function dialsOf(model: CoreModel, id: string, kind: Kind): KindPort[] {
    if (kind.plugin) return [];
    return kind.in.filter((port) => !isSwitch(kind, port.name) && port.flow === 'value' && port.type === 'number' && port.min !== undefined && port.max !== undefined
        && (pictured(kind.id, port.name) || (!folded(kind.id, port.name) && !panelDraws(kind.id, port.name))) && !model.patch.wires.has(holdOf(model.patch, `${id}.${port.name}`)));
}

/** What a hand slides on the real thing. */
const SLID: ReadonlySet<string> = new Set(['level', ...DRAWBARS]);

/** Wires from a device's knobs and faders to an instrument's dials, loudness and drawbars on faders, and the map they need. */
function dialLines(model: CoreModel, source: string, map: ReturnType<typeof readMap>, face: Pick<Face, 'controls' | 'guessed'>, target: string): string[] {
    const { controls, guessed = [] } = face;
    const kind = model.kinds.get(model.patch.nodes.get(target)?.kind ?? '');
    if (!kind) return [];
    const lines: string[] = [];
    const taken = new Set([...controls.map(([, , source]) => source).filter((source) => [...map.values()].some((entry) => sameSource(entry.source, source))), ...guessed]);
    const next = (type: 'knob' | 'fader') => controls.findIndex(([t, , said]) => t === type && !/r[123]$/.test(said) && !taken.has(said));
    const dials = dialsOf(model, target, kind);
    for (const port of [...dials.filter((p) => p.name === 'level'), ...dials.filter((p) => p.name !== 'level')]) {
        const [one, other] = SLID.has(port.name) ? ['fader', 'knob'] as const : ['knob', 'fader'] as const;
        const at = next(one) >= 0 ? next(one) : next(other);
        if (at < 0) break;
        const output = outputsOf(controls, map)[at]?.[0];
        if (!output || !isMappedOutput(MIDI, output)) break;
        const said = controls[at]![2];
        taken.add(said);
        map.set(output, entryFor(said, turnedOf(model, target, port)));
        lines.push(`wire ${source}.${output} -> ${holdOf(model.patch, `${target}.${port.name}`)}`);
    }
    return lines.length ? [`set ${source}.map ${quoteText(writeMap(map))}`, ...lines] : [];
}

/**
 * Joins controls of a device, called by their name or by what they send, to
 * inputs: the lines, with the map they need, or why it cannot be.
 */
export function joinLines(model: CoreModel, id: string, controls: readonly Control[], joins: ReadonlyArray<{ control: string; to: string }>): string[] | { refused: string } {
    // Each cable changes the map the next one is laid with.
    const patch = cloneDoc(model.patch);
    const now = { ...model, patch };
    const lines: string[] = [];
    for (const { control, to } of joins) {
        const asked = control.trim().toLowerCase();
        const says = (said: (one: Control) => string) => controls.findIndex((one) => said(one).toLowerCase() === asked);
        const at = [says(([, , source]) => source), says(controlName), says(([type, label]) => `${type} ${label}`), says(([, label]) => label)].find((found) => found >= 0);
        if (at === undefined || controls[at]![0] === 'keys') return { refused: `${id} has no control ${control} to join` };
        const [target, input] = splitRef(to);
        const port = model.kinds.get(patch.nodes.get(target)?.kind ?? '')?.in.find((one) => one.name === input);
        if (!port) return { refused: `there is no input ${to}` };
        const output = outputsOf(controls, readMap(textOf(now, id, 'map')), at)[at]?.[0];
        if (!output) return { refused: `${id} has no output left for ${control}` };
        const wire = controlWire(now, controls, at, `${id}.${output}`, to);
        const hold = holdOf(patch, to);
        // What plays along with the notes goes on beside it.
        const next = isHands(port)
            ? [...wire.lines, ...connectLines(now, wire.from, to)]
            : [...(patch.wires.has(hold) ? [`unwire ${hold}`] : []), ...wire.lines, `wire ${wire.from} -> ${hold}`];
        for (const line of next) applyOp(patch, parseOp(line)!);
        lines.push(...next);
    }
    return lines;
}

/** The lines by which a control lets go of all it turns, plays or presses with a cable, each where it stood, if that was kept, but for what goes `to` it next. */
export function letGo(model: CoreModel, id: string, source: string, to?: string): string[] {
    const map = readMap(textOf(model, id, 'map'));
    const joints = jointsOf(model.patch);
    const lines: string[] = [];
    for (const [output, { source: heard, start }] of [...map]) {
        if (!sameSource(heard, source)) continue;
        const reading = [...model.patch.wires].filter(([, from]) => from === `${id}.${output}`).map(([input]) => input);
        for (const input of reading) {
            const dial = dialOf(model.patch, input);
            // What adds it to something else, or presses with it, holds no value of its own.
            const holds = dial !== to && start !== null && !joints.has(splitRef(dial)[0]);
            lines.push(`unwire ${input}`, ...(holds ? [`set ${dial} ${formatNumber(start)}`] : []));
        }
        map.delete(output);
    }
    // A wheel that turns a dial no longer moves what is played as well.
    const played = outputWithoutMap(source);
    for (const [input, from] of model.patch.wires) if (from === `${id}.${played}` && input !== to) lines.push(`unwire ${input}`);
    return lines.length ? [...lines, ...tidyLines(model.patch, lines), `set ${id}.map ${quoteText(writeMap(map))}`] : [];
}

/**
 * A control taken to another input: it lets go of what it turned until now,
 * and turns `to` alone. Refused as {@link joinLines} is.
 */
export function takenTo(model: CoreModel, id: string, controls: readonly Control[], control: Control, to: string): string[] | { refused: string } {
    const lines = letGo(model, id, control[2], to);
    const patch = cloneDoc(model.patch);
    for (const line of lines) applyOp(patch, parseOp(line)!);
    const joins = joinLines({ ...model, patch }, id, controls, [{ control: control[2], to }]);
    return 'refused' in joins ? joins : [...lines, ...joins];
}

/** What a node plays: the nodes its notes, or those of its drum pads, go to, alone or added up with those of another, by themselves or through a track. */
function playedFrom(model: CoreModel, id: string, output = 'notes'): string[] {
    const joints = jointsOf(model.patch);
    const played = new Set<string>();
    const seen = new Set<string>();
    const follow = (from: string) => {
        for (const [to, by] of model.patch.wires) {
            if (by !== from) continue;
            let [node, port] = splitRef(to);
            for (; joints.has(node) && !seen.has(node); [node, port] = splitRef(joints.get(node)!)) seen.add(node);
            if (port === 'notes') played.add(node);
            else if (port === 'input' && model.patch.nodes.get(node)?.kind === TRACK_KIND && !seen.has(node)) {
                seen.add(node);
                follow(`${node}.notes`);
            }
        }
    };
    follow(`${id}.${output}`);
    return [...played];
}

/** Wires from a device's wheels and pedal to what it plays, beside those of the others that play it, where nothing else is wired. */
function bendLines(model: CoreModel, id: string, targets = playedFrom(model, id), reserved?: ReadonlySet<string>): string[] {
    const lines: string[] = [];
    for (const target of targets) {
        const inputs = model.kinds.get(model.patch.nodes.get(target)?.kind ?? '')?.in ?? [];
        for (const output of ['bend', 'sustain', 'wheel']) {
            const input = inputNameFor(output, inputs);
            if (!inputs.some((port) => port.name === input)) continue;
            const now = { ...model, patch: patchAfter(model.patch, lines) };
            const byHand = wiresInto(now.patch, `${target}.${input}`).every(({ from }) => {
                const [node, port] = splitRef(from);
                return port === output && [MIDI, KEYS].includes(now.patch.nodes.get(node)?.kind ?? '');
            });
            if (byHand) lines.push(...connectLines(now, `${id}.${output}`, `${target}.${input}`, reserved));
        }
    }
    return lines;
}

/** An input of the computer: its number, as the engine lists it, and its name. */
export interface MidiInput { n: number; name: string }

/** The input of the computer a name chooses, as the engine does. */
export function inputNamed(inputs: readonly MidiInput[], name: string): MidiInput | undefined {
    const port = portNamed(name, inputs.map((input) => input.name));
    return inputs.find((input) => input.name === port);
}

/** The `midi.in` nodes at the top of the patch that hear the computer's input `n`, on `channel` (1 to 16). */
export function nodesHearingInput(patch: CoreDoc, inputs: readonly MidiInput[], n: number, channel = 1): string[] {
    const model = { patch } as CoreModel;
    return [...patch.nodes].filter(([id, node]) => {
        if (node.kind !== MIDI) return false;
        const only = Number(node.sets.get('channel') ?? 0);
        if (only > 0 && only !== channel) return false;
        const name = textOf(model, id, 'name');
        if (name.trim()) return inputNamed(inputs, name)?.n === n;
        const device = Number(node.sets.get('device') ?? 0);
        return device === 0 || device === n;
    }).map(([id]) => id);
}

/** What a device plays with its keys, found on it after its pads brought it: the first instrument nothing plays. */
export function takeKeys(model: CoreModel, id: string, reserved: ReadonlySet<string>): string[] {
    if (reads(model, `${id}.notes`) || !reads(model, `${id}.${PADS}`)) return [];
    const into = (one: string) => throughTrack(model.patch, `${one}.notes`);
    const free = [...model.patch.nodes].find(([one, node]) => played(model.kinds.get(node.kind)) && !playedByHand(node) && !model.patch.wires.has(into(one)))?.[0];
    if (!free) return [];
    const joined = connectLines(model, `${id}.notes`, into(free), reserved);
    return [...joined, ...bendLines({ ...model, patch: patchAfter(model.patch, joined) }, id, [free], reserved)];
}

/** The dials of the one instrument a device plays, taken by the controls it is known to have that turn nothing yet. */
export function takeDials(model: CoreModel, id: string, face: Pick<Face, 'controls' | 'guessed'>): string[] {
    const plays = playedFrom(model, id);
    return plays.length === 1 ? dialLines(model, id, readMap(textOf(model, id, 'map')), face, plays[0]!) : [];
}

/**
 * A device's knobs and faders go on with its keys, from the instruments `left`
 * to another: only those the app gave them. What somebody gave a knob to by
 * hand it goes on turning, and each dial that is let go of stays where it is.
 */
export function dialsAlong(model: CoreModel, id: string, face: Pick<Face, 'controls' | 'guessed'>, left: ReadonlySet<string>, to: string): string[] {
    const written = textOf(model, id, 'map');
    const map = readMap(written);
    const lines: string[] = [];
    for (const [input, from] of model.patch.wires) {
        const [node, output] = splitRef(from);
        const entry = node === id ? map.get(output) : undefined;
        const dial = dialOf(model.patch, input);
        if (!entry || entry.byHand || !left.has(splitRef(dial)[0])) continue;
        lines.push(`unwire ${input}`, ...(entry.start === null ? [] : [`set ${dial} ${formatNumber(entry.start)}`]));
    }
    const now = { ...model, patch: patchAfter(model.patch, lines) };
    for (const [output, { byHand }] of [...map]) if (!byHand && !reads(now, `${id}.${output}`)) map.delete(output);
    const taken = dialLines(now, id, map, face, to);
    return [...lines, ...(taken.length || writeMap(map) === written ? taken : [`set ${id}.map ${quoteText(writeMap(map))}`])];
}

/** The lines of a step back, its maps with what became of their other controls since: `after` is what the step did (`mapBack`). */
export function mapsBack(patch: CoreDoc, lines: readonly string[], after: readonly string[]): string[] {
    const mapIn = (line: string) => {
        const op = /^set \S+\.map /.test(line) ? parseOp(line) : null;
        const value = op?.op === 'set' ? parseConst(op.value) : null;
        return op?.op === 'set' && value?.type === 'text' ? { ref: op.ref, text: value.value } : null;
    };
    return lines.map((line) => {
        const back = mapIn(line);
        const node = back && splitRef(back.ref)[0];
        if (!back || !node || patch.nodes.get(node)?.kind !== MIDI) return line;
        const left = after.map(mapIn).filter((one) => one?.ref === back.ref).at(-1);
        return left ? `set ${back.ref} ${quoteText(mapBack(textOf({ patch }, node, 'map'), left.text, back.text))}` : line;
    });
}

/** Whether a kind is played: notes go into it. */
const played = (kind: Kind | undefined) => kind?.in.some((port) => port.name === 'notes' && port.flow === 'event') ?? false;

/** What a card adds around the device on it: its edges, and its header with the row of sockets. */
const AROUND = { width: 30, height: 112 };
/** A device drawn as it is has nothing around it. */
const BARE = { width: 0, height: 0 };

/** The size of a device's card. */
export function cardOf(face: Face | null): { width: number; height: number } {
    const drawn = face ? drawnSize(face) : { width: 272, height: 72 };
    const around = face?.look ? BARE : AROUND;
    return { width: drawn.width + around.width, height: drawn.height + around.height };
}

/** Where a new device's card goes: left of what it plays, clear of the other cards. */
function placeBeside(model: CoreModel, overlay: CoreOverlay, own: { width: number; height: number }, target: string | null, known: Known): { x: number; y: number } {
    const boxes = [...model.patch.nodes].map(([id, node]) => ({ id, ...positionOf(model, overlay, id), ...(known.has(id) ? cardOf(known.get(id)!.face) : nodeSize(model, node.kind, id)) }));
    const beside = boxes.find((box) => box.id === target) ?? boxes[0];
    if (!beside) return { x: 0, y: 0 };
    const x = beside.x - own.width - 90;
    let y = beside.y;
    const covers = (box: (typeof boxes)[number]) => x < box.x + box.width + 24 && box.x < x + own.width + 24 && y < box.y + box.height + 24 && box.y < y + own.height + 24;
    for (let hit = boxes.find(covers); hit; hit = boxes.find(covers)) y = hit.y + hit.height + 25;
    return { x, y };
}

/** Which of its kind a control is, the endless ones counted after those that say where they are. */
function ranked(controls: readonly Control[], type: ControlType): Control[] {
    const endless = ([, , source]: Control) => (readSource(source)?.steps ? 1 : 0);
    return controls.filter(([t]) => t === type).sort((a, b) => endless(a) - endless(b));
}

/**
 * One device in the place of another that is gone: what knob 2 turned, its
 * knob 2 turns. A dial it has no control for keeps the value it has.
 */
/** The control of another device that stands for one: the pad of the same number for a pad. */
function counterpart(was: readonly Control[], has: readonly Control[], source: string): Control | undefined {
    const control = was.find(([, , other]) => sameSource(other, source));
    return control && ranked(has, control[0])[ranked(was, control[0]).indexOf(control)];
}

/** What the buttons of a device press as it comes: what its own transport does, and what the pads of the one before it were given. */
function doesLine(model: CoreModel, id: string, face: Face | null, was: Face | null | undefined): string[] {
    const own = readDoes(face?.does ?? '');
    const before = readDoes(was?.does ?? '');
    const given = [...readDoes(textOf(model, id, 'does'))].flatMap(([word, source]) => {
        if (before.get(word) === source) return [];
        const at = source === PEDAL ? source : counterpart(was?.controls ?? [], face?.controls ?? [], source)?.[2];
        return at ? [[word, at] as const] : [];
    });
    const written = writeDoes(new Map([...own, ...given]));
    return written === textOf(model, id, 'does') ? [] : [`set ${id}.does ${quoteText(written)}`];
}

function swapLines(model: CoreModel, id: string, was: readonly Control[], has: readonly Control[]): string[] {
    const map = readMap(textOf(model, id, 'map'));
    const next = new Map<string, Entry>();
    const lines: string[] = [];
    const taken = new Set<string>();
    const left: Array<[output: string, entry: Entry]> = [];
    const give = (output: string, entry: Entry, control: Control | undefined) => {
        if (!control || taken.has(control[2])) return false;
        taken.add(control[2]);
        next.set(output, { ...entry, source: control[2] });
        return true;
    };
    for (const [output, entry] of map) {
        const control = was.find(([, , source]) => sameSource(source, entry.source));
        const type = control?.[0] ?? TYPES[output[0]!]!;
        const rank = control ? ranked(was, type).indexOf(control) : Number(output.slice(1)) - 1;
        if (!give(output, entry, ranked(has, type)[rank])) left.push([output, entry]);
    }
    // A knob does for a fader and a fader for a knob.
    const spare = () => [...ranked(has, 'knob'), ...ranked(has, 'fader')].find(([, , source]) => !taken.has(source));
    for (const [output, entry] of left) {
        if (/^[kf]/.test(output) && give(output, entry, spare())) continue;
        for (const [to, from] of model.patch.wires) {
            if (from !== `${id}.${output}`) continue;
            lines.push(`unwire ${to}`);
            if (entry.start !== null) lines.push(`set ${dialOf(model.patch, to)} ${formatNumber(entry.start)}`);
        }
    }
    return [...lines, `set ${id}.map ${quoteText(writeMap(next))}`];
}

/** What a new project starts with (`core/examples/start.oj`). */
const SYNTH = 'instrument.synth';
const SPEAKER = 'audio.out';

/**
 * The device `name` with a synth of its own, or with drums where it is drums
 * itself, where there is nothing for it to play: heard at the speaker there
 * is, or at a new one on an empty canvas. Null where nothing makes a sound at
 * all, for pictures want no synth.
 */
function withSound(model: CoreModel, overlay: CoreOverlay, name: string, face: Pick<Face, 'controls' | 'guessed'>, own: { width: number; height: number }, reserved: ReadonlySet<string>, known: Known): { node: string; lines: string[] } | null {
    const hidden = backstage(model.patch);
    const cards = [...model.patch.nodes].filter(([node, { kind }]) => !hidden.has(node) && kind !== TRACK_KIND && kind !== TRANSPORT_KIND);
    const speaker = cards.find(([, { kind }]) => kind === SPEAKER)?.[0];
    const drums = isDrums(face.controls);
    const kind = drums ? DRUM_KIT.kind : SYNTH;
    if ((cards.length && !speaker) || !model.kinds.has(kind) || !model.kinds.has(SPEAKER)) return null;
    const id = freeId(model, MIDI, reserved);
    const taken = new Set([...reserved, id]);
    // With the speaker alone on the canvas the synth takes its place, and it makes room.
    const alone = cards.length <= 1;
    const size = nodeSize(model, kind, '');
    const at = speaker === undefined ? { x: own.width + 90, y: Math.max(0, own.height - cardOf(null).height) / 2 } : alone ? positionOf(model, overlay, speaker) : placeBeside(model, overlay, size, speaker, known);
    const beyond = { x: at.x + size.width + 90, y: at.y };
    const synth = addNodeLines(model, kind, at, new Map(), taken);
    const out = speaker === undefined ? addNodeLines(model, SPEAKER, beyond, new Map(), taken) : { id: speaker, lines: moveLines(model, overlay, new Map(alone ? [[speaker, beyond]] : [])) };
    const cardsNow = [...synth.lines, ...out.lines];
    const placed = { ...overlay, positions: new Map([...overlay.positions, [synth.id, at], ...(alone ? [[out.id, beyond] as const] : [])]) };
    const device = addNodeLines(model, MIDI, placeBeside({ ...model, patch: patchAfter(model.patch, cardsNow) }, placed, own, synth.id, known), new Map(), reserved, new Map([['name', name]]));
    const now = { ...model, patch: patchAfter(model.patch, [...cardsNow, ...device.lines]) };
    const heard = connectLines(now, `${synth.id}.audio`, heardThrough(now.patch, out.id), taken);
    const plays = drums ? [`wire ${id}.${PADS} -> ${synth.id}.notes`] : [`wire ${id}.notes -> ${synth.id}.notes`, ...bendLines(now, id, [synth.id]), ...dialLines(now, id, new Map(), face, synth.id)];
    return { node: id, lines: [...cardsNow, ...device.lines, ...heard, ...plays] };
}

/** What is known of the device each `midi.in` hears, and whether it is `gone`: not plugged in. */
export type Known = ReadonlyMap<string, { face: Face | null; gone: boolean }>;

/**
 * A device came: the lines that put it into the patch and what node it is, or
 * null when a node hears it already.
 *
 * 1. A `midi.in` that hears whatever there is becomes this device.
 * 2. The Keyboard card gives it its seat when it is all that plays, and plays
 *    something: the card stays where it is and its cables stay in.
 * 3. With no instrument free, it takes the place of a device that is gone
 *    (`known`), and its controls turn what that one's turned.
 * 4. Else it gets a card of its own, beside the chosen instrument or the first
 *    one nobody plays yet, with its notes wired in: one that only a track
 *    plays is free, and is played through that track. `chosen` may name the
 *    instrument or its track.
 * 5. With every instrument played already, that card plays the chosen one or
 *    the first together with what plays it, and takes the dials still free.
 * 6. With nothing it could play, a keyboard brings the synth a new project
 *    starts with, and on an empty canvas the speaker too, or it would play for
 *    nobody. What no one knows is a keyboard when a key of it came (`byKey`).
 *
 * Its drum pads play the one drum kit nothing plays (`drumPads.ts`). One that is
 * nothing but drum pads plays drums or nothing: the kit nobody plays, else
 * along with who plays one, else a kit it brings. It leaves the keyboard its
 * seat, and none of its controllers takes a dial.
 *
 * Its knobs and faders take the dials of what it plays, each at the value it
 * has, so nothing sounds different until one is turned.
 */
export function arriveLines(model: CoreModel, overlay: CoreOverlay, name: string, face: Face | null, chosen: ReadonlySet<string>, reserved: ReadonlySet<string>, known: Known = new Map(), byKey = false): { node: string; lines: string[] } | null {
    const came = placedLines(model, overlay, name, face, chosen, reserved, known, byKey);
    if (!came) return came;
    const lines = [...came.lines, ...doesLine(model, came.node, face, known.get(came.node)?.face)];
    if (!hasDrumPads(face?.controls ?? [])) return { ...came, lines };
    return { ...came, lines: [...lines, ...padLines({ patch: patchAfter(model.patch, lines) }, came.node)] };
}

/** Electronic drums and the drums they play. */
function drumsLines(model: CoreModel, overlay: CoreOverlay, name: string, face: Face | null, chosen: ReadonlySet<string>, reserved: ReadonlySet<string>, known: Known): { node: string; lines: string[] } {
    const own = cardOf(face);
    const into = (kit: string) => throughTrack(model.patch, `${kit}.notes`);
    const nodes = [...model.patch.nodes];
    const byHand = new Set(nodes.flatMap(([id, { kind }]) => (kind === MIDI || kind === KEYS ? [...playedFrom(model, id), ...playedFrom(model, id, PADS)] : [])));
    const kits = nodes.flatMap(([id, { kind }]) => (PLAYED_BY_HAND.has(kind) && (byHand.has(id) || !model.patch.wires.has(into(id))) ? [id] : []));
    const kit = kits.find((id) => chosen.has(id) || chosen.has(splitRef(into(id))[0])) ?? kits.find((id) => !byHand.has(id)) ?? kits[0];
    const brought = kit ? null : withSound(model, overlay, name, face ?? { controls: [] }, own, reserved, known);
    if (brought) return brought;
    const { id, lines } = addNodeLines(model, MIDI, placeBeside(model, overlay, own, kit ?? null, known), new Map(), reserved, new Map([['name', name]]));
    return { node: id, lines: [...moveLines(model, overlay, new Map()), ...lines, ...(kit ? connectLines(model, `${id}.${PADS}`, into(kit), new Set([...reserved, id])) : [])] };
}

function placedLines(model: CoreModel, overlay: CoreOverlay, name: string, face: Face | null, chosen: ReadonlySet<string>, reserved: ReadonlySet<string>, known: Known, byKey: boolean): { node: string; lines: string[] } | null {
    const nodes = [...model.patch.nodes];
    const own = cardOf(face);
    const devices = nodes.filter(([, node]) => node.kind === MIDI).map(([id]) => id);
    const named = quoteText(name);
    if (devices.some((id) => nameMatches(textOf(model, id, 'name'), name))) return null;
    const has = face ?? { controls: [] };
    const keep = (id: string) => [...bendLines(model, id), ...takeDials(model, id, has)];
    const open = devices.find((id) => textOf(model, id, 'name') === '' && numberOf(model, undefined, id, 'device') === 0 && ![...model.patch.wires.keys()].includes(`${id}.name`));
    if (open) return { node: open, lines: [`set ${open}.name ${named}`, ...keep(open)] };
    if (isDrums(has.controls)) return drumsLines(model, overlay, name, face, chosen, reserved, known);
    // A device wider than what it takes over from grows to the left, away from what it plays; one drawn as it is stays level with it.
    const grown = (id: string, was: { width: number; height: number }) => {
        const { x, y } = positionOf(model, overlay, id);
        const up = face?.look ? Math.max(0, own.height - was.height) / 2 : 0;
        return own.width - was.width > 40 ? moveLines(model, overlay, new Map([[id, { x: x - own.width + was.width, y: y - up }]])) : [];
    };
    const keyboards = nodes.filter(([, node]) => node.kind === KEYS).map(([id]) => id);
    const [seat] = keyboards;
    if (!devices.length && keyboards.length === 1 && seat && playedFrom(model, seat).length && !ROW_OUTPUTS.some((row) => reads(model, `${seat}.${row}`))) {
        return { node: seat, lines: [...grown(seat, { width: nodeSize(model, KEYS, seat).width, height: cardOf(null).height }), `kind ${seat} ${MIDI}`, `set ${seat}.name ${named}`, ...keep(seat)] };
    }
    const into = (id: string) => throughTrack(model.patch, `${id}.notes`);
    const picked = (id: string) => chosen.has(id) || chosen.has(splitRef(into(id))[0]);
    const instruments = nodes.filter(([id, node]) => played(model.kinds.get(node.kind)) && !model.patch.wires.has(into(id))).map(([id]) => id);
    // The drums are for its pads, where it has them, and something else for its keys.
    const forKeys = hasDrumPads(has.controls) ? instruments.find((id) => !playedByHand(model.patch.nodes.get(id)!)) : undefined;
    const free = instruments.find(picked) ?? forKeys ?? instruments[0] ?? null;
    const plays = [...known].filter(([id, { gone }]) => gone && playedFrom(model, id).length).map(([id]) => id);
    const place = plays.find((id) => chosen.has(id) || playedFrom(model, id).some(picked)) ?? plays[0];
    if (!free && place) {
        const was = known.get(place)!.face;
        const lines = [...grown(place, cardOf(was)), `set ${place}.name ${named}`, ...swapLines(model, place, was?.controls ?? [], has.controls)];
        // What the one before it had no control for is still free.
        const patch = cloneDoc(model.patch);
        for (const line of lines) if (!line.startsWith('layout ')) applyOp(patch, parseOp(line)!);
        const now = { ...model, patch };
        return { node: place, lines: [...lines, ...bendLines(now, place), ...takeDials(now, place, has)] };
    }
    const shared = [...devices, ...keyboards].flatMap((one) => playedFrom(model, one));
    const target = free ?? shared.find(picked) ?? shared[0] ?? null;
    const heard = !target && (byKey || has.controls.some(([type]) => type === 'keys')) ? withSound(model, overlay, name, has, own, reserved, known) : null;
    if (heard) return heard;
    const { id, lines } = addNodeLines(model, MIDI, placeBeside(model, overlay, own, target, known), new Map(), reserved, new Map([['name', name]]));
    // The others keep the places they are seen at.
    const places = moveLines(model, overlay, new Map());
    if (!target) return { node: id, lines: [...places, ...lines] };
    const taken = new Set([...reserved, id]);
    const joined = [...lines, ...connectLines(model, `${id}.notes`, into(target), taken)];
    return { node: id, lines: [...places, ...joined, ...bendLines({ ...model, patch: patchAfter(model.patch, joined) }, id, [target], taken), ...dialLines(model, id, new Map(), has, target)] };
}
