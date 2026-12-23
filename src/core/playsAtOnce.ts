/**
 * What is added plays: the cables a person would draw right after, as patch
 * text ({@link planEdit}), so that adding and joining are one step and one undo.
 *
 * - An effect (one sound in, one out) goes behind the card the person points at
 *   or has chosen, else right before the speaker, so it is heard in what plays.
 * - An instrument (notes in, sound out) hears the keyboard, and goes to the
 *   speaker beside what is there already. One that is played on its own card, a
 *   drum kit, leaves the keyboard to what it plays: nobody wants a drum with
 *   every note of the synth. A plugin says itself that it is one: some take a
 *   sound in too.
 * - A sound that waits to be started (a sample) goes to the speaker the same way.
 *
 * Only where there is one answer: with two speakers or two keyboards and none of
 * them chosen, the card stays loose. So does anything else, a tone above all: it
 * would sound by itself.
 */

import { backstage } from './backstage';
import { joinOf } from './cables';
import { patchAfter } from './joins';
import { PLAYED_BY_HAND } from './liveFaces';
import { connectLines, freeId, type CoreModel } from './projection';
import { splitRef, type Kind, type KindPort } from './protocol';

const SPEAKER = 'audio.out';

const isSound = (port: KindPort) => port.flow === 'stream' && port.type === 'audio';
const isNotes = (port: KindPort) => port.flow === 'event' && port.type === 'note';

/** The one item there is, or nothing. */
const only = <T>(items: readonly T[]): T | undefined => (items.length === 1 ? items[0] : undefined);

/** An output and the input it goes to. */
type Cable = [from: string, to: string];

/** The text that adds a node of `kind` where it plays, or null when nobody can say where that is. */
export function playsAtOnce(model: CoreModel, claimed: ReadonlySet<string>, kind: string, sets: ReadonlyMap<string, number> = new Map(), beside?: string): string[] | null {
    const id = freeId(model, kind, claimed);
    const cables = cablesFor(model, id, kind, beside);
    if (!cables.length) return null;
    return [[`node ${id} ${kind}`, ...[...sets].map(([port, value]) => `${port}=${value}`)].join(' '), ...cables.map(([from, to]) => `wire ${from} -> ${to}`)];
}

/** The lines that join a node of the patch, which nothing is wired to yet, to what plays there; `byHand` when it is hit on its card. None when nobody can say where. */
export function joinLines(model: CoreModel, claimed: ReadonlySet<string>, id: string, byHand?: boolean): string[] {
    let patch = model.patch;
    return cablesFor(model, id, patch.nodes.get(id)?.kind ?? '', undefined, byHand).flatMap(([from, to]) => {
        const lines = connectLines({ ...model, patch }, from, to, claimed);
        patch = patchAfter(patch, lines);
        return lines;
    });
}

function cablesFor(model: CoreModel, id: string, kind: string, beside?: string, byHand = PLAYED_BY_HAND.has(kind)): Cable[] {
    const spec = model.kinds.get(kind);
    if (!spec) return [];
    if (isEffect(spec)) return effectCables(model, id, spec, beside);
    if (isInstrument(spec)) return instrumentCables(model, id, spec, beside, byHand);
    return waits(spec) ? toSpeaker(model, id, spec) : [];
}

const isEffect = (kind: Kind) => kind.in.filter(isSound).length === 1 && kind.out.filter(isSound).length === 1 && (kind.plugin ? !kind.plugin.instrument : !kind.in.some(isNotes));
const isInstrument = (kind: Kind) => kind.in.some(isNotes) && kind.out.some(isSound) && (kind.plugin?.instrument || !kind.in.some(isSound));
/** Makes a sound, and nothing else, only when it is told to, by a trigger that nothing gives it by itself. */
const waits = (kind: Kind) => kind.out.length > 0 && kind.out.every(isSound) && kind.in.some((port) => port.flow === 'event' && !port.from) && !kind.in.some((port) => isSound(port) || isNotes(port));

/** Whether a kind of sound is silent while nothing is wired into it: an instrument, a sample that waits, an effect. One that is told what to do, a looper, may play on what it holds. */
export const silentAlone = (kind: Kind | undefined): boolean => Boolean(kind && (isInstrument(kind) || waits(kind) || (kind.in.some(isSound) && !kind.in.some((port) => port.flow === 'event'))));

function effectCables(model: CoreModel, id: string, spec: Kind, beside: string | undefined): Cable[] {
    const { from, to } = soundAt(model, beside);
    if (!from) return [];
    return [[from, `${id}.${spec.in.find(isSound)!.name}`], ...to.map((input): Cable => [`${id}.${spec.out.find(isSound)!.name}`, input])];
}

/** The sound an effect goes on and the inputs that hear it: behind `beside`, else before the speaker. */
function soundAt(model: CoreModel, beside: string | undefined): { from?: string; to: string[] } {
    const chosen = beside === undefined ? undefined : kindOf(model, beside);
    const out = chosen?.out.find(isSound);
    if (out) {
        const from = `${beside}.${out.name}`;
        const heard = [...model.patch.wires].flatMap(([to, source]) => (source === from ? [to] : []));
        const free = speakerIn(model);
        return { from, to: heard.length || !free || model.patch.wires.has(free) ? heard : [free] };
    }
    const speaker = chosen?.id === SPEAKER ? `${beside}.${chosen.in.find(isSound)!.name}` : speakerIn(model);
    const from = speaker && model.patch.wires.get(speaker);
    return from ? { from, to: [speaker] } : { to: [] };
}

function instrumentCables(model: CoreModel, id: string, spec: Kind, beside: string | undefined, byHand: boolean): Cable[] {
    const chosen = beside !== undefined && kindOf(model, beside)?.out.some(isNotes) ? beside : undefined;
    const keyboard = chosen ?? playerOf(model);
    const player = byHand && !chosen && keyboard !== undefined && plays(model, keyboard) ? undefined : keyboard;
    // What is set on it already, no cable takes away: the pedal of pads is down.
    const sets = model.patch.nodes.get(id)?.sets;
    const notes = player === undefined ? [] : joinOf(kindOf(model, player), spec, () => true).filter(([, input]) => !sets?.has(input)).map(([output, input]): Cable => [`${player}.${output}`, `${id}.${input}`]);
    // Played by nobody, it would only seem to work.
    return notes.length || byHand ? [...notes, ...toSpeaker(model, id, spec)] : [];
}

/** The cable that takes the sound of a new node to the speaker, beside what is heard there already. */
function toSpeaker(model: CoreModel, id: string, spec: Kind): Cable[] {
    const speaker = speakerIn(model);
    return speaker ? [[`${id}.${spec.out.find(isSound)!.name}`, speaker]] : [];
}

const kindOf = (model: CoreModel, node: string): Kind | undefined => model.kinds.get(model.patch.nodes.get(node)?.kind ?? '');

/** The only keyboard of this level, or the only one that plays something. */
function playerOf(model: CoreModel): string | undefined {
    const players = [...model.patch.nodes.keys()].filter((node) => {
        const kind = kindOf(model, node);
        return kind?.out.some(isNotes) && kind.in.every((port) => port.flow === 'value');
    });
    return only(players) ?? only(players.filter((node) => plays(model, node)));
}

const plays = (model: CoreModel, player: string): boolean => [...model.patch.wires.values()].some((from) => splitRef(from)[0] === player);

/** The sound input of the only speaker of this level: the metronome's own is on no canvas. */
function speakerIn(model: CoreModel): string | undefined {
    const hidden = backstage(model.patch);
    const speaker = only([...model.patch.nodes].filter(([id, node]) => node.kind === SPEAKER && !hidden.has(id)));
    const input = model.kinds.get(SPEAKER)?.in.find(isSound);
    return speaker && input ? `${speaker[0]}.${input.name}` : undefined;
}
