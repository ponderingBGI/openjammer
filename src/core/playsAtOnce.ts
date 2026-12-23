/**
 * What is added plays: the cables a person would draw right after, as patch
 * text ({@link planEdit}), so that adding and joining are one step and one undo.
 *
 * - An effect (one sound in, one out) goes behind the card the person points at
 *   or has chosen, else right before the speaker, so it is heard in what plays.
 * - An instrument (notes in, sound out) takes the keyboard (`keyboardInHand.ts`),
 *   and goes to the speaker beside what is there already: two cables in one
 *   socket add up (`joins.ts`).
 *
 * Only where there is one answer: with two speakers or two keyboards and none of
 * them chosen, the card stays loose. So does anything else, a tone above all: it
 * would sound by itself.
 */

import { afterStrip } from './backstage';
import { patchAfter } from './joins';
import { handLines, isInstrument, isNotes, isSound, kindOf, only, playerOf } from './keyboardInHand';
import { freeId, type CoreModel } from './projection';
import type { Kind } from './protocol';

const SPEAKER = 'audio.out';

/** The lines that add a node of `kind` where it plays, or null when nobody can say where that is. */
export function playsAtOnce(model: CoreModel, claimed: ReadonlySet<string>, kind: string, sets: ReadonlyMap<string, number> = new Map(), beside?: string): string[] | null {
    const spec = model.kinds.get(kind);
    if (!spec) return null;
    const id = freeId(model, kind, claimed);
    const node = [`node ${id} ${kind}`, ...[...sets].map(([port, value]) => `${port}=${value}`)].join(' ');
    const joins = isEffect(spec) ? effectJoins(model, id, spec, beside) : isInstrument(spec) ? instrumentJoins(model, id, spec, beside) : [];
    return joins.length ? [node, ...joins] : null;
}

const isEffect = (kind: Kind) => kind.in.filter(isSound).length === 1 && kind.out.filter(isSound).length === 1 && !kind.in.some(isNotes);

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
        // Behind the fader of its track, as a cable drawn from the card.
        const from = afterStrip(model.patch, `${beside}.${out.name}`);
        const heard = [...model.patch.wires].flatMap(([to, source]) => (source === from ? [to] : []));
        const free = speakerIn(model);
        return { from, to: heard.length || !free || model.patch.wires.has(free) ? heard : [free] };
    }
    const speaker = chosen?.id === SPEAKER ? `${beside}.${chosen.in.find(isSound)!.name}` : speakerIn(model);
    const from = speaker && model.patch.wires.get(speaker);
    return from ? { from, to: [speaker] } : { to: [] };
}

function instrumentJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const player = beside !== undefined && kindOf(model, beside)?.out.some(isNotes) ? beside : playerOf(model);
    const notes = player === undefined ? [] : handLines({ ...model, patch: patchAfter(model.patch, [`node ${id} ${spec.id}`]) }, player, id, true);
    // Played by nobody, it would only seem to work.
    if (!notes.length) return [];
    const speaker = speakerIn(model);
    return speaker ? [...notes, `wire ${id}.${spec.out.find(isSound)!.name} -> ${speaker}`] : notes;
}

/** The sound input of the only speaker of this level. */
function speakerIn(model: CoreModel): string | undefined {
    const speaker = only([...model.patch.nodes].filter(([, node]) => node.kind === SPEAKER));
    const input = model.kinds.get(SPEAKER)?.in.find(isSound);
    return speaker && input ? `${speaker[0]}.${input.name}` : undefined;
}
