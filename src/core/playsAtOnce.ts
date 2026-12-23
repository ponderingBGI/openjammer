/**
 * What is added plays: the cables a person would draw right after, as patch
 * text ({@link planEdit}), so that adding and joining are one step and one undo.
 *
 * - An effect (one sound in, one out) goes behind the card the person points at
 *   or has chosen, else right before the speaker, so it is heard in what plays.
 * - An instrument (notes in, sound out) hears the keyboard, and goes to the
 *   speaker beside what is there already. One that is played on its own card, a
 *   drum kit, leaves the keyboard to what it plays: nobody wants a drum with
 *   every note of the synth.
 *
 * Only where there is one answer: with two speakers or two keyboards and none of
 * them chosen, the card stays loose. So does anything else, a tone above all: it
 * would sound by itself.
 */

import { joinOf } from './cables';
import { PLAYED_BY_HAND } from './liveFaces';
import { freeId, freeName, type CoreModel } from './projection';
import { splitRef, type Kind, type KindPort } from './protocol';

const SPEAKER = 'audio.out';
const MIX = 'audio.mix';

const isSound = (port: KindPort) => port.flow === 'stream' && port.type === 'audio';
const isNotes = (port: KindPort) => port.flow === 'event' && port.type === 'note';

/** The one item there is, or nothing. */
const only = <T>(items: readonly T[]): T | undefined => (items.length === 1 ? items[0] : undefined);

/** The lines that add a node of `kind` where it plays, or null when nobody can say where that is. */
export function playsAtOnce(model: CoreModel, claimed: ReadonlySet<string>, kind: string, sets: ReadonlyMap<string, number> = new Map(), beside?: string): string[] | null {
    const spec = model.kinds.get(kind);
    if (!spec) return null;
    const id = freeId(model, kind, claimed);
    const node = [`node ${id} ${kind}`, ...[...sets].map(([port, value]) => `${port}=${value}`)].join(' ');
    const joins = isEffect(spec) ? effectJoins(model, id, spec, beside) : isInstrument(spec) ? instrumentJoins(model, claimed, id, spec, beside) : [];
    return joins.length ? [node, ...joins] : null;
}

const isEffect = (kind: Kind) => kind.in.filter(isSound).length === 1 && kind.out.filter(isSound).length === 1 && !kind.in.some(isNotes);
const isInstrument = (kind: Kind) => kind.in.some(isNotes) && kind.out.some(isSound) && !kind.in.some(isSound);

function effectJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const { from, to } = soundAt(model, beside);
    if (!from) return [];
    return [`wire ${from} -> ${id}.${spec.in.find(isSound)!.name}`, ...to.map((input) => `wire ${id}.${spec.out.find(isSound)!.name} -> ${input}`)];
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

function instrumentJoins(model: CoreModel, claimed: ReadonlySet<string>, id: string, spec: Kind, beside: string | undefined): string[] {
    const chosen = beside !== undefined && kindOf(model, beside)?.out.some(isNotes) ? beside : undefined;
    const keyboard = chosen ?? playerOf(model);
    const byHand = PLAYED_BY_HAND.has(spec.id);
    const player = byHand && !chosen && keyboard !== undefined && plays(model, keyboard) ? undefined : keyboard;
    const notes = player === undefined ? [] : joinOf(kindOf(model, player), spec, () => true).map(([output, input]) => `wire ${player}.${output} -> ${id}.${input}`);
    // Played by nobody, it would only seem to work.
    if (!notes.length && !byHand) return [];
    const sound = `${id}.${spec.out.find(isSound)!.name}`;
    const speaker = speakerIn(model);
    const heard = speaker && model.patch.wires.get(speaker);
    if (!speaker || !heard) return speaker ? [...notes, `wire ${sound} -> ${speaker}`] : notes;
    // Beside what is heard already: a free place in the mix there is, else in a new one.
    const [last] = splitRef(heard);
    const room = kindOf(model, last)?.id === MIX ? model.kinds.get(MIX)!.in.find((port) => isSound(port) && !model.patch.wires.has(`${last}.${port.name}`)) : undefined;
    if (room) return [...notes, `wire ${sound} -> ${last}.${room.name}`];
    const mix = model.kinds.get(MIX);
    const [first, second] = mix?.in.filter(isSound) ?? [];
    if (!mix || !first || !second) return notes;
    const both = freeName(model, 'mix', new Set([...claimed, id]));
    return [...notes, `node ${both} ${MIX}`, `wire ${heard} -> ${both}.${first.name}`, `wire ${sound} -> ${both}.${second.name}`, `wire ${both}.${mix.out.find(isSound)!.name} -> ${speaker}`];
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

/** The sound input of the only speaker of this level. */
function speakerIn(model: CoreModel): string | undefined {
    const speaker = only([...model.patch.nodes].filter(([, node]) => node.kind === SPEAKER));
    const input = model.kinds.get(SPEAKER)?.in.find(isSound);
    return speaker && input ? `${speaker[0]}.${input.name}` : undefined;
}
