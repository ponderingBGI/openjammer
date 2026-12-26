/**
 * The MIDI devices, for an agent: read what is plugged in and what each
 * control turns, join controls to dials, and draw a device that no one has
 * drawn yet from what is known of the model. A drawing is a guess: what a hand
 * then shows of the device always counts for more (`midi/learn.ts`).
 */

import type { CoreGraphBinding } from '../../core/coreGraph';
import { joinLines, textOf } from '../../core/deviceEdits';
import type { CoreModel } from '../../core/projection';
import { outputsOf, readMap } from '../../midi/controls';
import { deviceOf, isControlType, nameMatches, readSource, shownName, type Control, type Drawing } from '../../midi/devices';
import { deviceKey, faceFor, keepDrawn, undrawn, useDevices } from '../../midi/deviceStore';
import type { Account } from './account';
import type { ToolAnswer } from './runTool';
import { startConversation } from './talk';
import { ASK_TOOLS } from './toolbox';

const no = (text: string): ToolAnswer => ({ ok: false, text });

/** A control as an agent reads and writes it: `knob 74 31 4 9.5 13 Cutoff`. */
const sayControl = ([type, label, source]: Control) => `${type} ${source}${label ? ` ${label}` : ''}`;

/** The most controls a drawing may have, past any device there is, and the longest words on one. */
const MOST_CONTROLS = 320;
const MOST_LABEL = 24;

/** Read a drawing as `toolbox.ts` asks for it, or say what is wrong with it. */
export function readDrawing(given: unknown): Drawing | { refused: string } {
    const { name, height, controls: text } = (given && typeof given === 'object' ? given : {}) as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim() || typeof text !== 'string') return { refused: 'draw has a name, a height and controls' };
    const tall = Number(height);
    if (!(tall >= 5 && tall <= 300)) return { refused: 'height is in hundredths of the width, 5 to 300' };
    const controls: Control[] = [];
    const sent = new Set<string>();
    for (const [i, line] of text.split('\n').map((one) => one.trim()).entries()) {
        if (!line) continue;
        const wrong = (why: string) => ({ refused: `controls, line ${i + 1}: ${why}: ${line}` });
        const [type = '', source = '', ...rest] = line.split(/\s+/);
        const place = rest.slice(0, 4).map(Number);
        if (!isControlType(type)) return wrong('it starts with knob, fader, pad, button, wheel or keys');
        const read = readSource(source);
        if (!read || (read.what === 'keys') !== (type === 'keys') || read.to < read.number || read.to > 127) return wrong(`a ${type} does not send ${source || 'nothing'}`);
        if (place.length < 4 || !place.every(Number.isFinite)) return wrong('x y width height come after what it sends');
        const [x, y, w, h] = place as [number, number, number, number];
        if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > 101 || y + h > tall + 1) return wrong(`it lies outside the device, which is 100 wide and ${tall} high`);
        // Two that send the same are one to whoever listens.
        if (sent.has(source)) continue;
        sent.add(source);
        controls.push([type, rest.slice(4).join(' ').slice(0, MOST_LABEL), source, x, y, w, h]);
    }
    if (!controls.length || controls.length > MOST_CONTROLS) return { refused: `a device has 1 to ${MOST_CONTROLS} controls` };
    return { name: name.trim().slice(0, 60), height: tall, controls };
}

/** What is known of a device: its name, whether it is drawn, and its controls. */
function sayDevice(name: string, turns: (control: number) => string = () => ''): string {
    const state = useDevices.getState();
    const face = faceFor(state, name)!;
    const listed = deviceOf(state.library, name);
    const drawn = listed?.height !== undefined ? '' : state.drawn[deviceKey(state.library, name)]
        ? ' It was drawn by an agent.'
        : ' No one has drawn it.';
    const known = face.controls.length ? ` Its controls${drawn.startsWith(' No') ? ', as far as hands have shown' : ''}:\n${face.controls.map((control, i) => `${sayControl(control)}${turns(i)}`).join('\n')}` : '';
    // Listed and not drawn: what each control sends is known, and where it is is not.
    const list = drawn.startsWith(' No') && listed ? `\nThe library lists what it sends, and not where it is:\n${listed.controls.map(sayControl).join('\n')}` : '';
    return `${face.name} (port "${name}").${drawn}${known}${list}`;
}

const nodesOf = (model: CoreModel) => [...model.patch.nodes].flatMap(([id, node]) => (node.kind === 'midi.in' ? [{ id, name: textOf(model, id, 'name') }] : []));

function readDevices(model: CoreModel): string {
    const { here } = useDevices.getState();
    const nodes = nodesOf(model);
    const said = nodes.map(({ id, name }) => {
        if (!name) return `${id}: hears every device.`;
        const controls = faceFor(useDevices.getState(), name)!.controls;
        const outputs = outputsOf(controls, readMap(textOf(model, id, 'map')));
        const wires = [...model.patch.wires];
        const turns = (i: number) => {
            const to = wires.flatMap(([input, from]) => (outputs[i]!.some((output) => from === `${id}.${output}`) ? [input] : []));
            return to.length ? ` -> ${to.join(', ')}` : '';
        };
        return `${id}: ${here.some((port) => nameMatches(name, port)) ? '' : 'not plugged in: '}${sayDevice(name, turns)}`;
    });
    const loose = here.filter((port) => !nodes.some(({ name }) => nameMatches(name, port))).map((port) => `Plugged in and not on the canvas, where it comes when it is touched: ${shownName(port)} (port "${port}").`);
    return [...said, ...loose].join('\n\n') || 'No MIDI device is plugged in.';
}

/** Carry out one call of `devices`. */
export async function runDevices(binding: CoreGraphBinding, args: Record<string, unknown>, label: string): Promise<ToolAnswer> {
    const asked = typeof args.device === 'string' ? args.device.trim() : '';
    if (args.draw === undefined && args.join === undefined) return { ok: true, text: readDevices(binding.model()) };
    const nodes = nodesOf(binding.model());
    const node = nodes.find(({ id }) => id === asked) ?? nodes.find(({ name }) => asked && name && nameMatches(name, asked));
    const name = node?.name || useDevices.getState().here.find((port) => nameMatches(asked, port));
    if (!name) return no(`There is no device ${asked || '(say which with device)'}: read them with no arguments.`);
    if (args.draw !== undefined) {
        const { library } = useDevices.getState();
        if (deviceOf(library, name)?.height !== undefined) return no(`${deviceOf(library, name)!.name} is drawn already.`);
        const drawing = readDrawing(args.draw);
        if ('refused' in drawing) return no(`Nothing was drawn: ${drawing.refused}`);
        keepDrawn(deviceKey(library, name), drawing);
    }
    if (args.join === undefined) return { ok: true, text: 'Drawn.', ...(node ? { touched: [node.id] } : {}) };
    const joins = Array.isArray(args.join) ? args.join.map((one) => ({ control: String((one as { control?: unknown })?.control ?? ''), to: String((one as { to?: unknown })?.to ?? '') })) : [];
    if (!node || !joins.length) return no(node ? 'join is a list of {control, to}.' : `${shownName(name)} is not on the canvas yet: it comes when it is touched.`);
    let lines: string[] | { refused: string } = [];
    const answer = await binding.applyEdit((model) => {
        lines = joinLines(model, node.id, faceFor(useDevices.getState(), node.name)?.controls ?? [], joins);
        return 'refused' in lines ? null : lines;
    }, label, { quiet: true });
    if ('refused' in lines) return no(`Nothing was joined: ${(lines as { refused: string }).refused}`);
    if (!answer.ok) return no(`Nothing was joined: ${answer.reasons.join('; ') || 'the engine refused it'}`);
    return { ok: true, text: 'Joined.', touched: [node.id, ...joins.map(({ to }) => to.slice(0, to.lastIndexOf('.')))], changed: true };
}

const DRAW = `A musician plugged a MIDI controller into Openjammer that it has no drawing of, and is playing it now. If its name says which model it is and you know that model, draw it with one call of \`devices\`: every control it has, where it is on the real one, sending what it sends as it leaves the factory. What their hands have shown so far is true: draw those controls sending just that. A small control takes some of the room around it, so that a hand can hit it: at least 3 wide where there is room. Where you are not sure what a control sends, leave it out: it comes by itself when it is touched. If the name does not say which model it is ("USB MIDI Device"), or you do not know its layout, do not guess: call nothing and say "unknown".`;

/** How often a drawing that cannot be read is sent back. */
const TRIES = 2;

/** Ask the person's own account to draw a device. Throws a `TalkError` when the service does not answer. */
export async function drawDevice(account: Account, port: string, signal: AbortSignal): Promise<void> {
    const talk = await startConversation(account, DRAW, ASK_TOOLS.filter((tool) => tool.name === 'devices'));
    talk.say(sayDevice(port));
    let drawing: Drawing | null = null;
    try {
        for (let i = 0; i < TRIES && !drawing; i++) {
            const { calls } = await talk.next(signal, () => {});
            const [call] = calls;
            if (!call) break;
            const read = readDrawing(call.args?.draw);
            if (!('refused' in read)) drawing = read;
            else talk.answer(calls.map(({ id }) => ({ id, ok: false, text: read.refused })));
        }
    } finally {
        talk.end?.();
    }
    // While it was asked an outside agent, or a second page, may have drawn it.
    if (!signal.aborted && undrawn(useDevices.getState()).includes(port)) keepDrawn(deviceKey(useDevices.getState().library, port), drawing);
}
